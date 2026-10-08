import "./kumi-theme.css";
import "./style.css";
import { kumi } from "./kumi-sdk.js";

const hello = document.querySelector<HTMLParagraphElement>("#hello")!;
const form = document.querySelector<HTMLFormElement>("#ask")!;
const input = document.querySelector<HTMLTextAreaElement>("#input")!;
const output = document.querySelector<HTMLDivElement>("#output")!;
const result = document.querySelector<HTMLElement>("#result")!;
const button = form.querySelector("button")!;

async function main() {
  if (!kumi) {
    hello.textContent = "请在 Pi Kumi 的应用页里打开这个应用。";
    return;
  }
  try {
    await kumi.ready();
    const me = await kumi.user.get();
    hello.textContent = `你好，${me.user.name}（${me.workspace.name}）`;
    form.hidden = false;
    const draft = await kumi.data.user.get<string>("draft");
    if (draft) input.value = draft;
  } catch (e) {
    hello.textContent = (e as Error).message;
    return;
  }
  input.addEventListener("change", () => void kumi!.data.user.set("draft", input.value));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    button.disabled = true;
    result.hidden = false;
    output.textContent = "";
    try {
      const r = await kumi!.agents.chat("assistant", text, {
        onDelta: (t) => (output.textContent += t),
        onEvent: (ev) => {
          if (ev.kind === "approval_pending") output.textContent += `\n（等你在 Kumi 顶部确认：${ev.name}）\n`;
        },
      });
      if (r.status !== "completed") output.textContent += `\n（运行${r.status === "cancelled" ? "已取消" : "失败"}${r.error ? `：${r.error}` : ""}）`;
      else if (!output.textContent) output.textContent = r.text;
    } catch (err) {
      output.textContent = (err as Error).message;
    } finally {
      button.disabled = false;
    }
  });
}

void main();
