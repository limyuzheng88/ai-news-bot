import { describe, it, expect } from "vitest";
import { isFeed, findFeedLink, parseFeed, extractArticleLinks, htmlToText, extractTitle, decodeEntities, trimHtml } from "../src/parse";

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>OpenAI News</title>
<item><title><![CDATA[Introducing GPT & friends]]></title><link>https://openai.com/index/gpt-x/</link></item>
<item><title>Second post</title><link>https://openai.com/index/second/</link></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title>
<entry><title type="html">Atom &amp; one</title><link rel="alternate" href="https://ex.com/p/1"/></entry>
<entry><title>Atom two</title><link href="https://ex.com/p/2"/></entry></feed>`;

describe("isFeed", () => {
  it("detects by content type", () => expect(isFeed("application/rss+xml; charset=utf-8", "")).toBe(true));
  it("detects by body sniff", () => expect(isFeed("text/plain", RSS)).toBe(true));
  it("rejects html", () => expect(isFeed("text/html", "<!doctype html><html></html>")).toBe(false));
});

describe("findFeedLink", () => {
  it("resolves a relative alternate link", () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" title="x" href="/blog/rss.xml"></head>`;
    expect(findFeedLink(html, "https://ex.com/blog/")).toBe("https://ex.com/blog/rss.xml");
  });
  it("returns undefined when absent", () => expect(findFeedLink("<head></head>", "https://ex.com")).toBeUndefined());
});

describe("parseFeed", () => {
  it("parses RSS items in order, decoding CDATA", () => {
    expect(parseFeed(RSS)).toEqual([
      { url: "https://openai.com/index/gpt-x/", title: "Introducing GPT & friends" },
      { url: "https://openai.com/index/second/", title: "Second post" },
    ]);
  });
  it("parses Atom entries with link href", () => {
    expect(parseFeed(ATOM)).toEqual([
      { url: "https://ex.com/p/1", title: "Atom & one" },
      { url: "https://ex.com/p/2", title: "Atom two" },
    ]);
  });
});

describe("extractArticleLinks", () => {
  const page = `
    <nav><a href="/news">News</a><a href="/research">Research</a><a href="#main">Skip</a></nav>
    <a href="/news/big-launch"><span>Product</span> <h3>Big launch</h3></a>
    <a href="/news/big-launch#comments">Big launch again</a>
    <a href="https://www.anthropic.com/news/second-post?utm=x">Second post</a>
    <a href="/news/page/2">Next page</a>
    <a href="/news/tag/policy">Policy</a>
    <a href="https://other.com/news/elsewhere">External</a>
    <a href="mailto:x@y.z">Mail</a>`;
  it("normalises relative links, drops fragments/queries, dedupes, filters nav", () => {
    expect(extractArticleLinks(page, "https://www.anthropic.com/news")).toEqual([
      { url: "https://www.anthropic.com/news/big-launch", title: "Product Big launch" },
      { url: "https://www.anthropic.com/news/second-post", title: "Second post" },
    ]);
  });
  it("works with a trailing-slash listing url", () => {
    const html = `<a href="/the-batch/issue-380">Issue 380</a><a href="/the-batch/tag/letters">Letters</a><a href="/the-batch/about">About</a>`;
    expect(extractArticleLinks(html, "https://www.deeplearning.ai/the-batch/")).toEqual([
      { url: "https://www.deeplearning.ai/the-batch/issue-380", title: "Issue 380" },
    ]);
  });
  it("falls back to the slug when anchor text is empty", () => {
    const html = `<a href="/blog/my-cool-post"><img src="x.png"></a>`;
    expect(extractArticleLinks(html, "https://ex.com/blog")[0].title).toBe("my cool post");
  });
});

describe("htmlToText / extractTitle", () => {
  it("strips script/style/tags, decodes entities and truncates", () => {
    const html = `<style>.a{}</style><script>alert(1)</script><p>Hello &amp; <b>world</b></p>`;
    expect(htmlToText(html, 1000)).toBe("Hello & world");
    expect(htmlToText("<p>abcdefghij</p>", 5)).toBe("abcde");
  });
  it("prefers og:title over <title>", () => {
    expect(extractTitle(`<title>Site | X</title><meta property="og:title" content="Real &amp; title">`)).toBe("Real & title");
    expect(extractTitle(`<title> Plain </title>`)).toBe("Plain");
    expect(extractTitle(`<p>none</p>`)).toBeUndefined();
  });
});

describe("parse — review fixes", () => {
  it("decodes common typographic entities", () => {
    expect(decodeEntities("OpenAI&rsquo;s &ldquo;GPT&rdquo; &mdash; more&hellip;")).toBe("OpenAI’s “GPT” — more…");
  });
  it("does not throw on an out-of-range numeric entity", () => {
    expect(() => decodeEntities("x&#99999999;y")).not.toThrow();
  });
  it("finds articles outside the listing path when they use a common article path (e.g. OpenAI /index/)", () => {
    const html = `<a href="/index/new-model/">New model</a><a href="/pricing">Pricing</a>`;
    expect(extractArticleLinks(html, "https://openai.com/news/").map((i) => i.url)).toEqual(["https://openai.com/index/new-model"]);
  });
  it("a root listing page only accepts article-style paths, not every page", () => {
    const html = `<a href="/blog/post-1">Post</a><a href="/careers">Careers</a><a href="/pricing">Pricing</a>`;
    expect(extractArticleLinks(html, "https://ex.com/").map((i) => i.url)).toEqual(["https://ex.com/blog/post-1"]);
  });
  it("trimHtml keeps only the body, capped in size", () => {
    const big = `<head>${"h".repeat(5000)}</head><body>${"x".repeat(600_000)}</body>`;
    const out = trimHtml(big, 100_000);
    expect(out.startsWith("<body")).toBe(true);
    expect(out.length).toBe(100_000);
  });
});
