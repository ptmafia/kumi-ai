/** 走查 12 N10：中文全角标点挨着 ** 时粗体没渲染（CommonMark flanking 规则的 CJK 问题）。预处理 + 渲染后删零宽空格。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fixCjkEmphasis, rehypeStripZwsp } from "../src/features/conversation/cjkEmphasis.ts";

const render = (md: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeStripZwsp] }, fixCjkEmphasis(md)));

test("全角标点在 ** 里侧、外侧挨着汉字：粗体照常渲染，且不带零宽空格", () => {
  assert.equal(render("**规则内容：**每天 9 点检查"), "<p><strong>规则内容：</strong>每天 9 点检查</p>");
  assert.equal(render("看**「门店」**的数据"), "<p>看<strong>「门店」</strong>的数据</p>");
  assert.equal(render("结论是**（暂定）**下周再看"), "<p>结论是<strong>（暂定）</strong>下周再看</p>");
  assert.equal(render("- **期间：**上月\n- **门店：**全部"), "<ul>\n<li><strong>期间：</strong>上月</li>\n<li><strong>门店：</strong>全部</li>\n</ul>");
  assert.equal(render("日本語の**「店舗」**です"), "<p>日本語の<strong>「店舗」</strong>です</p>");
  assert.ok(!render("**规则内容：**每天").includes("​"));
});

test("不该动的：英文、代码、转义、列表符号原样", () => {
  assert.equal(fixCjkEmphasis("plain **bold** text"), "plain **bold** text");
  assert.equal(fixCjkEmphasis("`**规则：**每天`"), "`**规则：**每天`");
  assert.equal(fixCjkEmphasis("```\n**规则：**每天\n```"), "```\n**规则：**每天\n```");
  assert.equal(fixCjkEmphasis("\\**规则：\\**每天"), "\\**规则：\\**每天");
  assert.equal(fixCjkEmphasis("* 列表项"), "* 列表项");
  assert.equal(render("2 * 3 = 6"), "<p>2 * 3 = 6</p>");
});
