// 工具界面示例（交互卡片：应用界面进会话）。数据给界面、摘要给模型：tools.js 返回
//   { content: [{ type: "text", text: "一句摘要" }], structuredContent: { items: [...] } }
// 这里读 structuredContent 渲染；用户选了什么用 updateModelContext 告诉 Agent；点按钮才 sendMessage。
// 业务状态存 kumi.data（界面随时可能被收起或卸载）；onTeardown 里存草稿。
import "../kumi-theme.css";
import "../style.css";
import { kumi } from "../kumi-sdk.js";

type Item = { id: string; title: string; detail?: string };

const status = document.querySelector<HTMLParagraphElement>("#status")!;
const view = document.querySelector<HTMLElement>("#view")!;
const rows = document.querySelector<HTMLDivElement>("#rows")!;
const note = document.querySelector<HTMLSpanElement>("#note")!;
const use = document.querySelector<HTMLButtonElement>("#use")!;
let selected: string | null = null;

function render(items: Item[]) {
  rows.replaceChildren(
    ...items.map((it) => {
      const row = document.createElement("label");
      row.className = "row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "pick";
      radio.checked = it.id === selected;
      radio.addEventListener("change", () => {
        selected = it.id;
        use.disabled = false;
        // 告诉 Agent 用户在界面上选了什么（下一次模型请求时带上），不替用户说话
        void kumi!.updateModelContext({ selected: it.id, title: it.title });
      });
      const text = document.createElement("span");
      text.textContent = it.detail ? `${it.title} · ${it.detail}` : it.title;
      row.append(radio, text);
      return row;
    }),
  );
  view.hidden = false;
}

async function main() {
  if (!kumi) {
    status.textContent = "请在 Kumi 里打开这个界面。";
    return;
  }
  try {
    await kumi.ready();
  } catch (e) {
    status.textContent = (e as Error).message;
    return;
  }
  // 按位置调整布局：会话里的卡片（inline）紧凑，分栏（side）宽松
  document.body.dataset.view = kumi.host.view;
  kumi.onHostContextChanged(() => (document.body.dataset.view = kumi!.host.view));
  const draft = await kumi.data.user.get<string>("tool-view:selected").catch(() => null);
  if (draft) selected = draft;
  kumi.onTeardown(async () => {
    if (selected) await kumi!.data.user.set("tool-view:selected", selected);
  });
  const args = await kumi.toolInput();
  note.textContent = Object.keys(args).length ? `参数：${JSON.stringify(args)}` : "";
  kumi.onToolResult((r) => {
    status.hidden = true;
    const items = (r.structuredContent?.items as Item[] | undefined) ?? [];
    if (!items.length) {
      status.hidden = false;
      status.textContent = r.content?.find((c) => c.type === "text")?.text as string ?? "没有结果";
      return;
    }
    render(items);
  });
  use.addEventListener("click", async () => {
    if (!selected) return;
    use.disabled = true;
    try {
      // 用户明确点了按钮才发消息（以用户身份发到会话，标「来自应用」）
      await kumi!.sendMessage(`用 ${selected}`);
    } catch (e) {
      note.textContent = (e as Error).message;
    } finally {
      use.disabled = false;
    }
  });
}

void main();
