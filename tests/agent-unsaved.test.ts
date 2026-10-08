import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLeaveGuards, createLeavePass } from "../src/app/leaveGuard.ts";
import { createHashGuard } from "../src/app/useRoute.ts";
import { UnsavedBar } from "../src/features/agents/editor/UnsavedBar.tsx";

test("leaveGuard：没有注册拦截时直接离开", () => {
  const g = createLeaveGuards();
  let left = 0;
  assert.equal(g.isBlocked(), false);
  assert.equal(g.request(() => left++), true);
  assert.equal(left, 1);
});

test("leaveGuard：有未保存更改时拦下并交给页面确认；页面放弃更改后调用 leave 才真正离开", () => {
  const g = createLeaveGuards();
  let dirty = true;
  // 用类型断言初始化：写成 `let asked: … = null` 的话，TS 会把后面的 asked 收窄成 null，asked!() 报错
  let asked = null as (() => void) | null;
  let left = 0;
  g.set({ isBlocking: () => dirty, ask: (leave) => (asked = leave) });
  assert.equal(g.isBlocked(), true);
  assert.equal(g.request(() => left++), false);
  assert.equal(left, 0, "确认之前不能离开");
  dirty = false;
  asked!();
  assert.equal(left, 1);
  assert.equal(g.isBlocked(), false);
});

test("leaveGuard：isBlocking 为 false（没有改动或已经放弃）时放行", () => {
  const g = createLeaveGuards();
  let asked = 0;
  g.set({ isBlocking: () => false, ask: () => asked++ });
  let left = 0;
  assert.equal(g.request(() => left++), true);
  assert.equal(left, 1);
  assert.equal(asked, 0);
});

test("leaveGuard：取消注册只移除自己，不会清掉后注册的页面", () => {
  const g = createLeaveGuards();
  const off1 = g.set({ isBlocking: () => true, ask: () => {} });
  const off2 = g.set({ isBlocking: () => true, ask: () => {} });
  off1();
  assert.equal(g.isBlocked(), true);
  off2();
  assert.equal(g.isBlocked(), false);
});

test("接入点（Review Focus 1）：go、hashchange、切换 / 新建工作空间、退出登录都经过离开拦截", () => {
  const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  const route = read("src/app/useRoute.ts");
  assert.match(route, /requestLeave\(\(\) => \{\s*location\.hash = hash;/, "go() 要经过 requestLeave");
  // 修复第 1 轮 F3：拦截逻辑抽进 createHashGuard 之后，行为由下面的 createHashGuard 用例覆盖；
  // 这里只静态确认 useRoute() 真的把 isLeaveBlocked/requestLeave 接给了它
  assert.match(route, /isBlocked:\s*isLeaveBlocked/, "hashchange 的守卫要接到 isLeaveBlocked");
  assert.match(route, /request:\s*requestLeave/, "hashchange 的守卫要接到 requestLeave");
  // 工作空间切换 / 新建、语言、退出都在账号菜单里（feat/account-menu）
  const ws = read("src/app/AccountMenu.tsx");
  assert.equal((ws.match(/requestLeave\(/g) ?? []).length, 4, "切换、新建工作空间、切换语言、退出登录四处");
  // 终审 Minor 4：离开动作把 Promise 交回去，失败时页面的一次性放行随之作废（不能写成 () => void doSwitch(id)）
  assert.match(ws, /requestLeave\(\(\) => doSwitch\(id\)\)/);
  assert.match(ws, /requestLeave\(\(\) => createWorkspace\(\)\)/);
  assert.match(ws, /requestLeave\(\(\) => signOut\(\)\)/);
});

test("createLeavePass（终审 Minor 4）：确认离开后只放行紧接着的那一次检查，不需要先丢草稿", () => {
  const g = createLeaveGuards();
  const pass = createLeavePass();
  const dirty = true; // 草稿一直在：确认离开时不再先 discard()
  let asked = null as (() => void) | null;
  g.set({ isBlocking: () => !pass.consume() && dirty, ask: (leave) => (asked = leave) });
  let hops = 0;
  // 路由跳转：leave() 只是改地址，真正的放行发生在随后那次 hashchange 的检查里
  g.request(() => {
    hops++;
    assert.equal(g.isBlocked(), false, "确认后的那次 hashchange 检查放行");
  });
  assert.equal(hops, 0);
  pass.leave(asked!);
  assert.equal(hops, 1);
  assert.equal(g.isBlocked(), true, "放行只用一次：之后的离开照样要确认");
});

test("createLeavePass（终审 Minor 4）：离开动作是异步的（切换工作空间、退出登录）且失败了——草稿还在，放行作废、拦截恢复", async () => {
  const pass = createLeavePass();
  let fail!: () => void;
  const switching = new Promise<void>((r) => (fail = r)); // doSwitch 自己 catch 了错误、只 toast，所以是 resolve
  pass.leave(() => switching);
  fail();
  await switching;
  await Promise.resolve();
  assert.equal(pass.consume(), false, "动作结束后放行作废：用户留在原页，下一次离开要重新确认");
});

/** 修复第 1 轮 F1/F2/F3：把 hashchange 拦截的纯逻辑抽成 createHashGuard，脱离 window/history 做行为测试。 */
test("createHashGuard：没有拦截时，hash 变化正常放行", () => {
  let hash = "#/a";
  let onRouteCalls = 0;
  const g = createHashGuard({
    read: () => hash,
    cancel: () => assert.fail("不应该调用 cancel"),
    replace: () => assert.fail("不应该调用 replace"),
    isBlocked: () => false,
    request: () => assert.fail("不应该调用 request") as never,
    onRoute: () => onRouteCalls++,
  });
  hash = "#/b";
  g.onChange();
  assert.equal(onRouteCalls, 1);
  // 没变化时不该重复放行
  g.onChange();
  assert.equal(onRouteCalls, 1);
});

test("createHashGuard：拦下后用户取消——地址改回原来的，而且不会再触发一次拦截", () => {
  let hash = "#/editor";
  const cancels: string[] = [];
  const requests: number[] = [];
  let onRouteCalls = 0;
  const g = createHashGuard({
    read: () => hash,
    cancel: (h) => {
      cancels.push(h);
      hash = h; // 模拟 history.replaceState：地址改回去，不会自己再触发一次 hashchange
    },
    replace: () => assert.fail("取消场景不应该调用 replace"),
    isBlocked: () => true,
    request: (leave) => {
      requests.push(1);
      void leave; // 用户取消：不调用 leave
      return false;
    },
    onRoute: () => onRouteCalls++,
  });
  hash = "#/list"; // 浏览器已经把地址改到目标了，触发一次 hashchange
  g.onChange();
  assert.deepEqual(cancels, ["#/editor"], "取消：地址改回原来的编辑器地址");
  assert.equal(hash, "#/editor");
  assert.equal(requests.length, 1);
  assert.equal(onRouteCalls, 0);
  // 地址已经改回去了，就算又收到一次 hashchange 也不该再拦一次
  g.onChange();
  assert.equal(cancels.length, 1, "不会再触发一次拦截");
  assert.equal(requests.length, 1);
});

test("createHashGuard：拦下后用户确认——用 replace 跳到目标地址，只跳一次（修复 F1：不再用 location.hash 赋值多推历史）", () => {
  let hash = "#/editor";
  const cancels: string[] = [];
  const replaces: string[] = [];
  // 用类型断言初始化，理由同 leaveGuard 测试里的 asked：写成 `let pendingLeave: … = null` 会被 TS 收窄成 null
  let pendingLeave = null as (() => void) | null;
  let onRouteCalls = 0;
  const g = createHashGuard({
    read: () => hash,
    cancel: (h) => cancels.push(h),
    replace: (h) => replaces.push(h),
    isBlocked: () => true,
    request: (leave) => {
      pendingLeave = leave;
      return false;
    },
    onRoute: () => onRouteCalls++,
  });
  hash = "#/list";
  g.onChange();
  assert.deepEqual(cancels, ["#/editor"]);
  assert.equal(replaces.length, 0, "确认之前不跳");
  pendingLeave?.();
  assert.deepEqual(replaces, ["#/list"], "确认后用 replace 跳到目标地址，且只跳一次");
  assert.equal(onRouteCalls, 0, "onRoute 由真正的 hashchange（replace 触发的那次）负责，不是这里直接调用");
});

test("createHashGuard：bypass 命中时直接放行，并清掉 bypass（修复 F2）", () => {
  let hash = "#/editor";
  let onRouteCalls = 0;
  let blockedCalls = 0;
  const cancels: string[] = [];
  const requests: number[] = [];
  const g = createHashGuard({
    read: () => hash,
    cancel: (h) => cancels.push(h),
    replace: () => {},
    isBlocked: () => {
      blockedCalls++;
      return true; // 即使表单仍然是"未保存"，bypass 命中也要跳过这个检查
    },
    request: (leave) => {
      requests.push(1);
      void leave;
      return false;
    },
    onRoute: () => onRouteCalls++,
  });
  g.setBypass("#/agents/new-id");
  hash = "#/agents/new-id";
  g.onChange();
  assert.equal(onRouteCalls, 1, "bypass 命中直接放行");
  assert.equal(blockedCalls, 0, "不会调用 isBlocked");
  assert.equal(cancels.length, 0, "bypass 命中不应该走拦截");
  assert.equal(requests.length, 0, "bypass 命中不应该走拦截");
  // bypass 只对那一次生效：后面再来一次不同的 hash 变化，要恢复正常的拦截检查（这次真的被拦下，是预期行为）
  hash = "#/agents/another-id";
  g.onChange();
  assert.equal(blockedCalls, 1, "bypass 清掉之后恢复正常拦截检查");
  assert.deepEqual(cancels, ["#/agents/new-id"], "正常拦截路径：地址改回上一次放行时记下的 shown");
  assert.equal(requests.length, 1);
});

test("createHashGuard：bypass 只管紧接着的下一次 hashchange——没被消费（目标与当前 hash 相同、不会触发 hashchange）也不能残留下来放行以后的离开", () => {
  let hash = "#/";
  let dirty = false;
  let onRouteCalls = 0;
  const requests: number[] = [];
  const g = createHashGuard({
    read: () => hash,
    cancel: () => {},
    replace: () => {},
    isBlocked: () => dirty,
    request: () => (requests.push(1), false),
    onRoute: () => onRouteCalls++,
  });
  // 在首页切换工作空间后 replaceRoute({name:"home"})：目标就是当前 hash，浏览器不派发 hashchange，bypass 没被消费
  g.setBypass("#/");
  // 之后进了编辑器（正常放行一次），改了内容，再用浏览器后退回到 #/
  hash = "#/agents/a1";
  g.onChange();
  assert.equal(onRouteCalls, 1);
  dirty = true;
  hash = "#/";
  g.onChange();
  assert.equal(requests.length, 1, "这次后退必须走离开确认，不能被残留的 bypass 放行");
  assert.equal(onRouteCalls, 1);
});

test("createHashGuard：guard 已经 dispose 之后到达的 hashchange 要放行，不再检查拦截或 bypass", () => {
  let hash = "#/editor";
  let onRouteCalls = 0;
  let blockedCalls = 0;
  const g = createHashGuard({
    read: () => hash,
    cancel: () => assert.fail("dispose 之后不应该走拦截"),
    replace: () => assert.fail("dispose 之后不应该走拦截"),
    isBlocked: () => {
      blockedCalls++;
      return true;
    },
    request: () => assert.fail("dispose 之后不应该走拦截") as never,
    onRoute: () => onRouteCalls++,
  });
  g.dispose();
  hash = "#/list";
  g.onChange();
  assert.equal(onRouteCalls, 1, "dispose 之后放行");
  assert.equal(blockedCalls, 0, "dispose 之后不再检查是否拦截");
});

test("UnsavedBar：墨色浮条；写明调试仍在用旧配置；主按钮文字可以是「保存并重试」", () => {
  const html = renderToStaticMarkup(h(UnsavedBar, { note: "调试仍在用旧配置", primaryLabel: "保存并重试", saving: false, onDiscard() {}, onSave() {} }));
  assert.match(html, /有未保存的更改 · 调试仍在用旧配置/);
  assert.match(html, />放弃<\/button>/);
  assert.match(html, />保存并重试<\/button>/);
  // 浮条本身是墨色：排除掉幽灵按钮的 hover:bg-ink-inverse/10
  assert.match(html, /class="[^"]*\sbg-ink\s/);
  assert.match(html, /shadow-pop/);
  // 浏览器脚本用 getByRole("status", { name: "未保存的更改" }) 定位浮条上的按钮
  assert.match(html, /role="status"[^>]*aria-label="未保存的更改"/);
  const plain = renderToStaticMarkup(h(UnsavedBar, { note: null, primaryLabel: "保存", saving: false, onDiscard() {}, onSave() {} }));
  assert.match(plain, />有未保存的更改</);
});

test("createLeavePass（复审遗留）：leave() 同步抛错时放行复位，错误照常抛出——下一次离开不会被误放行", () => {
  const pass = createLeavePass();
  assert.throws(
    () =>
      pass.leave(() => {
        throw new Error("离开失败");
      }),
    /离开失败/,
  );
  assert.equal(pass.consume(), false);
});
