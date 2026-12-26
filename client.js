/**
 * @local/dsh-session-delete — browser half.
 *
 * 三个入口：
 *   1. 会话行「...」菜单里的「删除会话」（slot: sidebar.workspaces.session.menu.item）
 *   2. 左栏图标行里的「会话回收站」（slot: sidebar.panellist）+ 对应主面板（slot: main, key 同名）
 *   3. 全屏浮层对话框（slot: shell.overlay），承载二次确认与「会话运行中」拦截提示
 *
 * 删除成功后调用 ctx.sessions.refresh() 重拉列表：磁盘日志已被移到回收站，
 * host 的 listSessions() 不再返回该条，行随即消失。
 */
window.__ModuleLoader__.load({
	id: "@local/dsh-session-delete",
	factory: (require) => {
		const react = require("react");
		const h = react.createElement;
		const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = react;

		const NS = "dsh-session-delete";
		const API_BASE = "/api/dsh-session-delete";
		const PANEL_KEY = "session-trash";
		const MENU_ORDER = 550;

		// ---- i18n -------------------------------------------------------
		const ZH = {
			"menu.delete": "删除会话",
			"menu.move": "移动到工作区…",
			"dialog.confirm.title": "删除会话",
			"dialog.confirm.body": "即将把「{title}」移到回收站，之后可以从会话回收站恢复。",
			"dialog.confirm.hint": "工作区里的这一行会立即消失。",
			"dialog.confirm.ok": "移到回收站",
			"dialog.confirm.cancel": "取消",
			"dialog.running.title": "会话正在进行中，无法执行删除！",
			"dialog.running.body": "如要删除会话，请先停止会话。",
			"dialog.running.ok": "知道了",
			"dialog.error.title": "删除失败",
			"dialog.move.title": "移动会话",
			"dialog.move.body": "把「{title}」移到哪个工作区？",
			"dialog.move.ok": "移动",
			"dialog.move.loading": "正在读取工作区…",
			"dialog.move.empty": "没有其他工作区可移动，请先新建一个工作区。",
			"dialog.move.failed": "移动失败",
			"dialog.move.running": "会话正在进行中，请先停止后再移动。",
			"dialog.move.stopHint": "请先停止这个会话，再试一次。",
			"toast.deleted": "删除成功，已移到回收站",
			"toast.moved": "已移动到「{workspace}」",
			"dialog.done.title": "已移到回收站",
			"dialog.done.body": "「{title}」已移入会话回收站。",
			"trash.panel.title": "会话回收站",
			"trash.panel.subtitle": "被删除的会话暂存于此，可恢复或彻底删除。",
			"trash.panel.root": "回收站目录",
			"trash.panel.empty": "回收站是空的。",
			"trash.panel.loading": "正在读取…",
			"trash.panel.selectAll": "全选",
			"trash.panel.selected": "已选 {count} 项",
			"trash.panel.restore": "恢复所选",
			"trash.panel.purge": "彻底删除所选",
			"trash.panel.emptyAll": "清空回收站",
			"trash.panel.refresh": "刷新",
			"trash.panel.deletedAt": "删除时间",
			"trash.panel.size": "占用",
			"trash.panel.noLog": "日志缺失",
			"trash.panel.confirmEmpty": "清空回收站会永久删除全部条目，无法撤销。确定继续？",
			"trash.panel.confirmPurge": "彻底删除所选 {count} 项，无法撤销。确定继续？",
			"trash.panel.failed": "操作失败：{message}",
			"trash.panel.restored": "已恢复 {count} 项，列表将刷新。",
			"trash.panel.purged": "已彻底删除 {count} 项。",
			"common.cancel": "取消",
			"common.confirm": "确定",
			"common.close": "关闭",
			"panellist.label": "会话回收站",
		};
		const EN = {
			"menu.delete": "Delete session",
			"menu.move": "Move to workspace…",
			"dialog.confirm.title": "Delete session",
			"dialog.confirm.body": "“{title}” will move to the recycle bin and can be restored from there.",
			"dialog.confirm.hint": "The row disappears from the workspace immediately.",
			"dialog.confirm.ok": "Move to recycle bin",
			"dialog.confirm.cancel": "Cancel",
			"dialog.running.title": "This session is running and cannot be deleted!",
			"dialog.running.body": "Stop the session first, then delete it.",
			"dialog.running.ok": "Got it",
			"dialog.error.title": "Delete failed",
			"dialog.move.title": "Move session",
			"dialog.move.body": "Move “{title}” to which workspace?",
			"dialog.move.ok": "Move",
			"dialog.move.loading": "Loading workspaces…",
			"dialog.move.empty": "No other workspace is available. Create one first.",
			"dialog.move.failed": "Move failed",
			"dialog.move.running": "This session is running; stop it before moving.",
			"dialog.move.stopHint": "Stop this session first, then try again.",
			"toast.deleted": "Deleted — moved to the recycle bin",
			"toast.moved": "Moved to “{workspace}”",
			"dialog.done.title": "Moved to recycle bin",
			"dialog.done.body": "“{title}” is now in the session recycle bin.",
			"trash.panel.title": "Session recycle bin",
			"trash.panel.subtitle": "Deleted sessions wait here until you restore or purge them.",
			"trash.panel.root": "Recycle bin folder",
			"trash.panel.empty": "The recycle bin is empty.",
			"trash.panel.loading": "Loading…",
			"trash.panel.selectAll": "Select all",
			"trash.panel.selected": "{count} selected",
			"trash.panel.restore": "Restore selected",
			"trash.panel.purge": "Delete permanently",
			"trash.panel.emptyAll": "Empty recycle bin",
			"trash.panel.refresh": "Refresh",
			"trash.panel.deletedAt": "Deleted",
			"trash.panel.size": "Size",
			"trash.panel.noLog": "log missing",
			"trash.panel.confirmEmpty": "Emptying the recycle bin deletes every entry for good. Continue?",
			"trash.panel.confirmPurge": "Permanently delete the {count} selected entries. Continue?",
			"trash.panel.failed": "Operation failed: {message}",
			"trash.panel.restored": "Restored {count} entries; refreshing the list.",
			"trash.panel.purged": "Permanently deleted {count} entries.",
			"common.cancel": "Cancel",
			"common.confirm": "OK",
			"common.close": "Close",
			"panellist.label": "Session recycle bin",
		};

		function detectLang() {
			try {
				const active = typeof navigator !== "undefined" ? navigator.language : "zh";
				return String(active || "zh").toLowerCase().startsWith("zh") ? "zh" : "en";
			} catch {
				return "zh";
			}
		}

		function makeTranslate(bound) {
			const dict = detectLang() === "zh" ? ZH : EN;
			return (key, params) => {
				let text;
				if (typeof bound === "function") {
					try {
						// locale.bind(ns) 返回已绑定命名空间的取词函数，key 不再带前缀。
						const value = bound(key);
						if (typeof value === "string" && value.length > 0 && value !== key) text = value;
					} catch {
						// fall through to the bundled dictionary
					}
				}
				if (text === undefined) text = dict[key] !== undefined ? dict[key] : key;
				if (params && typeof params === "object") {
					text = text.replace(/\{(\w+)\}/g, (whole, name) =>
						params[name] === undefined ? whole : String(params[name]),
					);
				}
				return text;
			};
		}

		// ---- host api ---------------------------------------------------
		async function callHost(path, payload) {
			const init =
				payload === undefined
					? { method: "GET", cache: "no-store", headers: { accept: "application/json" } }
					: {
							method: "POST",
							cache: "no-store",
							headers: { "content-type": "application/json", accept: "application/json" },
							body: JSON.stringify(payload),
					  };
			let response;
			try {
				response = await fetch(API_BASE + path, init);
			} catch (error) {
				return { ok: false, status: 0, data: { message: error instanceof Error ? error.message : String(error) } };
			}
			let data = {};
			try {
				data = await response.json();
			} catch {
				data = {};
			}
			return { ok: response.ok && data && data.ok !== false, status: response.status, data: data || {} };
		}

		function refreshSessionList(ctx) {
			try {
				const sessions = ctx && ctx.get ? ctx.get("sessions") : undefined;
				if (sessions && typeof sessions.refresh === "function") {
					Promise.resolve(sessions.refresh()).catch(() => {});
					return;
				}
			} catch {
				// the list also refreshes on the next poll
			}
		}

		// ---- dialog store ----------------------------------------------
		function createDialogStore() {
			let state = null;
			const listeners = new Set();
			const emit = () => {
				for (const listener of [...listeners]) {
					try {
						listener();
					} catch {
						// a broken subscriber must not block the others
					}
				}
			};
			return {
				get: () => state,
				open(next) {
					state = next;
					emit();
				},
				close() {
					state = null;
					emit();
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
			};
		}

		// 删除成功只用一条自动消失的提示条，不再用带关闭按钮的弹窗。
		function createToastStore() {
			let state = null;
			let timer = null;
			const listeners = new Set();
			const emit = () => {
				for (const listener of [...listeners]) {
					try {
						listener();
					} catch {
						// 单个订阅者异常不影响其他订阅者
					}
				}
			};
			return {
				get: () => state,
				show(message) {
					if (timer !== null) window.clearTimeout(timer);
					state = { message, seq: Date.now() + Math.random() };
					emit();
					timer = window.setTimeout(() => {
						timer = null;
						state = null;
						emit();
					}, 1800);
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
			};
		}

		// ---- styles -----------------------------------------------------
		const CSS = `
.dsd-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.58);padding:24px}
.dsd-dialog{width:min(440px,100%);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,.32);padding:22px 24px 18px}
.dsd-dialog-danger{border-color:var(--dsw-alias-state-error-primary,#d33)}
.dsd-dialog-title{margin:0 0 10px;font-size:17px;font-weight:600;line-height:1.4}
.dsd-dialog-huge{margin:0 0 10px;font-size:20px;font-weight:700;line-height:1.45;color:var(--dsw-alias-state-error-primary,#d33)}
.dsd-dialog-body{margin:0 0 6px;font-size:14px;line-height:1.6;color:var(--dsw-alias-label-primary,#222)}
.dsd-dialog-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#888)}
.dsd-dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
.dsd-btn{appearance:none;border-radius:9px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);font-size:13px;line-height:1;padding:9px 16px;cursor:pointer;font-family:inherit}
.dsd-btn:hover{background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.04))}
.dsd-btn:disabled{opacity:.5;cursor:not-allowed}
.dsd-btn-primary{background:#2563eb;border-color:#2563eb;color:#fff}
.dsd-btn-primary:hover{filter:none;background:#1d4ed8;border-color:#1d4ed8;color:#fff}
.dsd-btn-danger{background:var(--dsw-alias-state-error-primary,#d33);border-color:transparent;color:#fff}
.dsd-btn-danger:hover{filter:brightness(1.06);background:var(--dsw-alias-state-error-primary,#d33)}
.dsd-menu-row{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:var(--dsw-alias-state-error-primary,#d33);font:inherit;font-size:13px;line-height:1.2;padding:8px 12px;border-radius:8px;cursor:pointer;text-align:left}
.dsd-menu-row:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d33) 12%,transparent)}
.dsd-menu-row-neutral{color:var(--dsw-alias-label-primary,#222)}
.dsd-menu-row-neutral:hover{background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.06))}
.dsd-move-list{display:flex;flex-direction:column;gap:6px;margin:12px 0 4px;max-height:260px;overflow:auto}
.dsd-move-item{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;font:inherit;padding:9px 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));background:transparent;color:var(--dsw-alias-label-primary,#222);cursor:pointer}
.dsd-move-item:hover{background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.04))}
.dsd-move-item[aria-checked="true"]{border-color:var(--dsw-alias-brand-primary,#3b6cf6);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary,#3b6cf6)}
.dsd-move-name{font-size:13px;font-weight:550}
.dsd-move-path{font-size:11px;color:var(--dsw-alias-label-tertiary,#888);word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
/* 主题的 bg-overlay 带透明度，会和下面的会话文字重叠；移动窗用固定实色底和白字按钮，保证任何主题下都能看清。 */
.dsd-dialog-move{width:min(500px,100%);background:#fff;color:#111827;border-color:#cbd5e1;box-shadow:0 24px 64px rgba(0,0,0,.45)}
.dsd-dialog-move .dsd-dialog-title{margin-bottom:12px;font-size:21px;font-weight:700;color:#111827}
.dsd-dialog-move .dsd-dialog-body{font-size:16px;line-height:1.6;color:#1f2937}
.dsd-dialog-move .dsd-dialog-hint{font-size:14px;line-height:1.6;color:#4b5563}
.dsd-dialog-move .dsd-move-list{gap:8px;max-height:340px;margin:14px 0 6px;padding-right:2px}
.dsd-dialog-move .dsd-move-item{gap:4px;padding:11px 14px;background:#f8fafc;border:1px solid #cbd5e1;color:#111827}
.dsd-dialog-move .dsd-move-item:hover{background:#eff6ff;border-color:#93c5fd}
.dsd-dialog-move .dsd-move-item[aria-checked="true"]{background:#eff6ff;border-color:#2563eb;box-shadow:inset 0 0 0 1px #2563eb}
.dsd-dialog-move .dsd-move-name{font-size:17px;font-weight:650;line-height:1.4;color:#111827}
.dsd-dialog-move .dsd-move-path{font-size:13px;line-height:1.5;color:#475569}
.dsd-dialog-move .dsd-btn{font-size:14px;font-weight:600;padding:10px 18px;background:#f3f4f6;border-color:#cbd5e1;color:#111827}
.dsd-dialog-move .dsd-btn:hover{background:#e5e7eb;color:#111827}
.dsd-dialog-move .dsd-btn-primary{background:#2563eb;border-color:#2563eb;color:#fff}
.dsd-dialog-move .dsd-btn-primary:hover{background:#1d4ed8;border-color:#1d4ed8;color:#fff}
.dsd-toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:2147483001;padding:9px 18px;border-radius:999px;background:var(--dsw-alias-bg-overlay,#1f2328);color:var(--dsw-alias-label-primary,#fff);border:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.14));box-shadow:0 10px 30px rgba(0,0,0,.28);font-size:13px;line-height:1.4;pointer-events:none;white-space:nowrap;animation:dsd-toast-in .16s ease-out}
@keyframes dsd-toast-in{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}
.dsd-trash{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#111)}
.dsd-trash-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:22px 26px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08))}
.dsd-trash-title{margin:0 0 4px;font-size:18px;font-weight:650}
.dsd-trash-subtitle{margin:0;font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-secondary,#666)}
.dsd-trash-root{margin:6px 0 0;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#999);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
.dsd-trash-toolbar{display:flex;align-items:center;gap:10px;padding:12px 26px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));flex-wrap:wrap}
.dsd-trash-count{font-size:12.5px;color:var(--dsw-alias-label-secondary,#666);margin-right:auto}
.dsd-trash-list{flex:1;min-height:0;overflow:auto;padding:10px 18px 24px}
.dsd-trash-row{display:grid;grid-template-columns:26px 1fr auto auto;align-items:center;gap:12px;padding:11px 12px;border-radius:10px;border:1px solid transparent}
.dsd-trash-row:hover{background:var(--dsw-alias-bg-layer-1,#fafafa);border-color:var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
.dsd-trash-name{font-size:13.5px;font-weight:550;line-height:1.35;word-break:break-word}
.dsd-trash-meta{margin-top:3px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#999);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
.dsd-trash-col{font-size:12px;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
.dsd-trash-empty{padding:56px 26px;text-align:center;font-size:13px;color:var(--dsw-alias-label-tertiary,#999)}
.dsd-check{width:15px;height:15px;accent-color:var(--dsw-alias-brand-primary,#3b6cf6);cursor:pointer}
.dsd-panel-icon{display:block}
`;

		function installStyles() {
			if (typeof document === "undefined") return () => {};
			const existing = document.querySelector('style[data-plugin-css="dsh-session-delete"]');
			if (existing) return () => {};
			const style = document.createElement("style");
			style.dataset.plugin = "dsh-session-delete";
			style.dataset.pluginCss = "dsh-session-delete";
			style.textContent = CSS;
			document.head.appendChild(style);
			return () => {
				style.remove();
			};
		}

		// ---- icons -------------------------------------------------------
		function TrashIcon(props) {
			const size = typeof props.size === "number" && props.size > 0 ? props.size : 18;
			return h(
				"svg",
				{
					className: "dsd-panel-icon",
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.6,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				h("path", { d: "M4 7h16" }),
				h("path", { d: "M9.5 7V5.4a1.4 1.4 0 0 1 1.4-1.4h2.2a1.4 1.4 0 0 1 1.4 1.4V7" }),
				h("path", { d: "M6.4 7l.9 11.7A1.9 1.9 0 0 0 9.2 20.5h5.6a1.9 1.9 0 0 0 1.9-1.8L17.6 7" }),
				h("path", { d: "M10.3 11v5.4" }),
				h("path", { d: "M13.7 11v5.4" }),
			);
		}

		// ---- dialog ------------------------------------------------------
		function SessionToast(props) {
			const store = props.store;
			const state = useSyncExternalStore(store.subscribe, store.get, store.get);
			if (state === null) return null;
			return h("div", { key: String(state.seq), className: "dsd-toast", role: "status", "aria-live": "polite", children: state.message });
		}

		function SessionDeleteDialog(props) {
			const store = props.store;
			const t = props.t;
			const state = useSyncExternalStore(store.subscribe, store.get, store.get);
			const [busy, setBusy] = useState(false);
			const [spaces, setSpaces] = useState(null);
			const [spaceError, setSpaceError] = useState("");
			const [picked, setPicked] = useState("");
			const isMove = state !== null && state.kind === "move";
			const stateSessionId = state !== null ? state.sessionId : "";

			useEffect(() => {
				if (state === null) return undefined;
				const onKey = (event) => {
					if (event.key === "Escape") store.close();
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [state, store]);

			useEffect(() => {
				if (!isMove) return undefined;
				let cancelled = false;
				setSpaces(null);
				setSpaceError("");
				setPicked("");
				callHost("/workspaces?sessionId=" + encodeURIComponent(stateSessionId || "")).then((result) => {
					if (cancelled) return;
					if (!result.ok) {
						setSpaceError(result.data.message || String(result.status));
						setSpaces([]);
						return;
					}
					const items = (Array.isArray(result.data.items) ? result.data.items : []).filter((item) => item && !item.current);
					setSpaces(items);
					if (items.length === 1) setPicked(items[0].id);
				}).catch((error) => {
					if (cancelled) return;
					setSpaceError(error instanceof Error ? error.message : String(error));
					setSpaces([]);
				});
				return () => {
					cancelled = true;
				};
			}, [isMove, stateSessionId]);

			if (state === null) return null;

			const kind = state.kind;
			const title = state.title || state.sessionId || "";

			const danger = kind === "confirm";
			const classes = "dsd-dialog" + (danger ? " dsd-dialog-danger" : "") + (kind === "move" ? " dsd-dialog-move" : "");

			const body =
				kind === "confirm"
					? [
							h("p", { key: "b", className: "dsd-dialog-body", children: t("dialog.confirm.body", { title }) }),
							h("p", { key: "h", className: "dsd-dialog-hint", children: t("dialog.confirm.hint") }),
					  ]
					: kind === "running"
					? [
							h("p", { key: "b", className: "dsd-dialog-body", children: t("dialog.confirm.body", { title }) }),
					  ]
					: kind === "done"
					? [h("p", { key: "b", className: "dsd-dialog-body", children: t("dialog.done.body", { title }) })]
					: kind === "move"
					? [
							h("p", { key: "b", className: "dsd-dialog-body", children: t("dialog.move.body", { title }) }),
							h("div", { key: "l", className: "dsd-move-list", role: "radiogroup" },
								spaces === null && spaceError === ""
									? h("p", { className: "dsd-dialog-hint", children: t("dialog.move.loading") })
									: spaceError !== ""
									? h("p", { className: "dsd-dialog-hint", children: spaceError })
									: spaces.length === 0
									? h("p", { className: "dsd-dialog-hint", children: t("dialog.move.empty") })
									: spaces.map((item) =>
											h("button", {
												key: String(item.id),
												type: "button",
												role: "radio",
												"aria-checked": picked === item.id ? "true" : "false",
												className: "dsd-move-item",
												onClick: () => setPicked(item.id),
											},
												h("span", { className: "dsd-move-name", children: item.title || String(item.id) }),
												h("span", { className: "dsd-move-path", children: item.path || "" }),
											)),
							),
					  ]
					: [h("p", { key: "b", className: "dsd-dialog-body", children: state.message || "" })];

			let heading;
			if (kind === "running") {
				heading = h("p", { className: "dsd-dialog-huge", children: state.message || t("dialog.running.title") });
			} else if (kind === "confirm") {
				heading = h("h2", { className: "dsd-dialog-title", children: t("dialog.confirm.title") });
			} else if (kind === "done") {
				heading = h("h2", { className: "dsd-dialog-title", children: t("dialog.done.title") });
			} else if (kind === "move") {
				heading = h("h2", { className: "dsd-dialog-title", children: state.heading || t("dialog.move.title") });
			} else {
				heading = h("h2", { className: "dsd-dialog-title", children: state.heading || t("dialog.error.title") });
			}

			const onConfirm = async () => {
				if (busy) return;
				setBusy(true);
				try {
					await props.onConfirm(kind === "move" ? { ...state, targetWorkspaceId: picked } : state);
				} finally {
					setBusy(false);
				}
			};

			const actions = [];
			if (kind === "confirm") {
				actions.push(
					h("button", {
						key: "cancel",
						type: "button",
						className: "dsd-btn",
						disabled: busy,
						onClick: () => store.close(),
						children: t("dialog.confirm.cancel"),
					}),
					h("button", {
						key: "ok",
						type: "button",
						className: "dsd-btn dsd-btn-danger",
						disabled: busy,
						onClick: onConfirm,
						children: t("dialog.confirm.ok"),
					}),
				);
			} else if (kind === "move") {
				actions.push(
					h("button", {
						key: "cancel",
						type: "button",
						className: "dsd-btn",
						disabled: busy,
						onClick: () => store.close(),
						children: t("dialog.confirm.cancel"),
					}),
					h("button", {
						key: "ok",
						type: "button",
						className: "dsd-btn dsd-btn-primary",
						disabled: busy || picked === "",
						onClick: onConfirm,
						children: t("dialog.move.ok"),
					}),
				);
			} else if (kind === "running") {
				// 用户要求：主提示用大字，下行小字给出该怎么办。
				actions.push(
					h("button", {
						key: "ok",
						type: "button",
						className: "dsd-btn dsd-btn-primary",
						onClick: () => store.close(),
						children: t("dialog.running.ok"),
					}),
				);
			} else {
				actions.push(
					h("button", {
						key: "close",
						type: "button",
						className: "dsd-btn",
						onClick: () => store.close(),
						children: t("common.close"),
					}),
				);
			}

			return h(
				"div",
				{
					className: "dsd-overlay",
					onMouseDown: (event) => {
						if (event.target === event.currentTarget) store.close();
					},
				},
				h(
					"div",
					{ className: classes, role: "dialog", "aria-modal": "true" },
					heading,
					kind === "running"
						? [
								h("p", { key: "sm", className: "dsd-dialog-hint", style: { fontSize: "13px" }, children: state.hint || t("dialog.running.body") }),
						  ]
						: body,
					h("div", { className: "dsd-dialog-actions" }, actions),
				),
			);
		}

		// ---- session menu row -------------------------------------------
		function SessionDeleteMenuRow(props) {
			const t = props.t;
			const store = props.store;
			const useMenuOpenState =
				typeof props.useMenuOpenState === "function"
					? props.useMenuOpenState
					: props.hooks && typeof props.hooks.menuOpenState === "function"
					? props.hooks.menuOpenState
					: undefined;

			let setMenuOpen;
			try {
				if (typeof useMenuOpenState === "function") {
					const pair = useMenuOpenState();
					if (Array.isArray(pair)) setMenuOpen = pair[1];
				}
			} catch {
				setMenuOpen = undefined;
			}

			const onClick = useCallback(() => {
				try {
					if (typeof setMenuOpen === "function") setMenuOpen(false);
				} catch {
					// closing the menu is best effort
				}
				store.open({ kind: "confirm", sessionId: props.sessionId, title: props.displayTitle });
			}, [setMenuOpen, store, props.sessionId, props.displayTitle]);

			const onClickMove = useCallback(() => {
				try {
					if (typeof setMenuOpen === "function") setMenuOpen(false);
				} catch {
					// closing the menu is best effort
				}
				store.open({ kind: "move", sessionId: props.sessionId, title: props.displayTitle });
			}, [setMenuOpen, store, props.sessionId, props.displayTitle]);

			const moveIcon = h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" },
				h("path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }),
				h("path", { d: "M9 13h6m-2.5-2.5L15 13l-2.5 2.5" }),
			);

			return [
				h(
					"button",
					{ key: "move", type: "button", role: "menuitem", className: "dsd-menu-row dsd-menu-row-neutral", onClick: onClickMove },
					moveIcon,
					h("span", { children: t("menu.move") }),
				),
				h(
					"button",
					{ key: "delete", type: "button", role: "menuitem", className: "dsd-menu-row", onClick },
					h(TrashIcon, { size: 14 }),
					h("span", { children: t("menu.delete") }),
				),
			];
		}

		// ---- recycle bin panel -------------------------------------------
		function formatBytes(bytes) {
			const value = typeof bytes === "number" && Number.isFinite(bytes) ? bytes : 0;
			if (value < 1024) return value + " B";
			const units = ["KB", "MB", "GB", "TB"];
			let size = value / 1024;
			let index = 0;
			while (size >= 1024 && index < units.length - 1) {
				size /= 1024;
				index += 1;
			}
			return size.toFixed(size >= 10 ? 0 : 1) + " " + units[index];
		}

		function formatWhen(millis) {
			if (typeof millis !== "number" || !Number.isFinite(millis) || millis <= 0) return "—";
			try {
				return new Date(millis).toLocaleString();
			} catch {
				return "—";
			}
		}

		function TrashPanel(props) {
			const t = props.t;
			const ctx = props.ctx;
			const [items, setItems] = useState([]);
			const [root, setRoot] = useState("");
			const [phase, setPhase] = useState("loading");
			const [message, setMessage] = useState("");
			const [picked, setPicked] = useState(() => new Set());
			const [busy, setBusy] = useState(false);
			const alive = useRef(true);

			useEffect(() => {
				alive.current = true;
				return () => {
					alive.current = false;
				};
			}, []);

			const load = useCallback(async () => {
				setPhase("loading");
				const result = await callHost("/list");
				if (!alive.current) return;
				if (result.ok && Array.isArray(result.data.items)) {
					setItems(result.data.items);
					setRoot(typeof result.data.root === "string" ? result.data.root : "");
					setPhase("ready");
					setPicked((current) => {
						const names = new Set(result.data.items.map((item) => item.name));
						const next = new Set();
						for (const name of current) if (names.has(name)) next.add(name);
						return next;
					});
					setMessage("");
				} else {
					setPhase("ready");
					setMessage(result.data.message || t("trash.panel.failed", { message: result.status }));
				}
			}, [t]);

			useEffect(() => {
				void load();
			}, [load]);

			const toggle = (name) => {
				setPicked((current) => {
					const next = new Set(current);
					if (next.has(name)) next.delete(name);
					else next.add(name);
					return next;
				});
			};

			const allPicked = items.length > 0 && picked.size === items.length;

			const toggleAll = () => {
				setPicked(allPicked ? new Set() : new Set(items.map((item) => item.name)));
			};

			const runRestore = async () => {
				if (busy || picked.size === 0) return;
				setBusy(true);
				try {
					const result = await callHost("/restore", { names: [...picked] });
					const done = Array.isArray(result.data.results) ? result.data.results.filter((entry) => entry.ok).length : 0;
					await load();
					if (done > 0) {
						setMessage(t("trash.panel.restored", { count: done }));
						refreshSessionList(ctx);
					} else {
						const failed = Array.isArray(result.data.results) ? result.data.results.find((entry) => !entry.ok) : undefined;
						setMessage(t("trash.panel.failed", { message: (failed && failed.message) || result.status }));
					}
				} finally {
					setBusy(false);
				}
			};

			const runPurge = async () => {
				if (busy || picked.size === 0) return;
				if (!window.confirm(t("trash.panel.confirmPurge", { count: picked.size }))) return;
				setBusy(true);
				try {
					const result = await callHost("/purge", { names: [...picked] });
					const done = Array.isArray(result.data.results) ? result.data.results.filter((entry) => entry.ok).length : 0;
					await load();
					if (done > 0) setMessage(t("trash.panel.purged", { count: done }));
				} finally {
					setBusy(false);
				}
			};

			const runEmpty = async () => {
				if (busy || items.length === 0) return;
				if (!window.confirm(t("trash.panel.confirmEmpty"))) return;
				setBusy(true);
				try {
					await callHost("/empty", {});
					await load();
				} finally {
					setBusy(false);
				}
			};

			const rows = items.map((item) => {
				const label = item.title && String(item.title).trim() !== "" ? item.title : item.sessionId || item.name;
				return h(
					"label",
					{ key: item.name, className: "dsd-trash-row" },
					h("input", {
						type: "checkbox",
						className: "dsd-check",
						checked: picked.has(item.name),
						onChange: () => toggle(item.name),
					}),
					h(
						"span",
						null,
						h("div", { className: "dsd-trash-name", children: label }),
						h("div", {
							className: "dsd-trash-meta",
							children: (item.sessionId || item.name) + (item.hasLog === false ? " · " + t("trash.panel.noLog") : ""),
						}),
					),
					h("span", { className: "dsd-trash-col", children: formatWhen(item.deletedAt) }),
					h("span", { className: "dsd-trash-col", children: formatBytes(item.bytes) }),
				);
			});

			const body =
				phase === "loading"
					? h("div", { className: "dsd-trash-empty", children: t("trash.panel.loading") })
					: items.length === 0
					? h("div", { className: "dsd-trash-empty", children: t("trash.panel.empty") })
					: h("div", { className: "dsd-trash-list" }, rows);

			return h(
				"div",
				{ className: "dsd-trash" },
				h(
					"div",
					{ className: "dsd-trash-head" },
					h(
						"div",
						null,
						h("h1", { className: "dsd-trash-title", children: t("trash.panel.title") }),
						h("p", { className: "dsd-trash-subtitle", children: t("trash.panel.subtitle") }),
						root ? h("p", { className: "dsd-trash-root", children: t("trash.panel.root") + ": " + root }) : null,
					),
					h("button", {
						type: "button",
						className: "dsd-btn",
						disabled: busy,
						onClick: () => void load(),
						children: t("trash.panel.refresh"),
					}),
				),
				h(
					"div",
					{ className: "dsd-trash-toolbar" },
					h("label", { className: "dsd-btn", style: { display: "flex", alignItems: "center", gap: "8px" } },
						h("input", { type: "checkbox", className: "dsd-check", checked: allPicked, onChange: toggleAll }),
						h("span", { children: t("trash.panel.selectAll") }),
					),
					h("span", { className: "dsd-trash-count", children: message || t("trash.panel.selected", { count: picked.size }) }),
					h("button", {
						type: "button",
						className: "dsd-btn",
						disabled: busy || picked.size === 0,
						onClick: () => void runRestore(),
						children: t("trash.panel.restore"),
					}),
					h("button", {
						type: "button",
						className: "dsd-btn dsd-btn-danger",
						disabled: busy || picked.size === 0,
						onClick: () => void runPurge(),
						children: t("trash.panel.purge"),
					}),
					h("button", {
						type: "button",
						className: "dsd-btn",
						disabled: busy || items.length === 0,
						onClick: () => void runEmpty(),
						children: t("trash.panel.emptyAll"),
					}),
				),
				body,
			);
		}

		// ---- plugin body -------------------------------------------------
		const inject = ["slots", "locale"];

		function apply(ctx) {
			const store = createDialogStore();
			const toast = createToastStore();

			let bound = null;
			try {
				if (ctx.locale && typeof ctx.locale.register === "function") {
					ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), "dsh-session-delete: dictionaries");
				}
				if (ctx.locale && typeof ctx.locale.bind === "function") bound = ctx.locale.bind(NS);
			} catch {
				bound = null;
			}
			const t = makeTranslate(bound);

			ctx.effect(() => installStyles(), "dsh-session-delete: styles");

			const onConfirm = async (state) => {
				if (state.kind === "move") {
					const result = await callHost("/move", {
						sessionId: state.sessionId,
						targetWorkspaceId: state.targetWorkspaceId,
					});
					if (result.status === 409) {
						store.open({
							kind: "running",
							sessionId: state.sessionId,
							title: state.title,
							message: result.data.message || t("dialog.move.running"),
							hint: t("dialog.move.stopHint"),
						});
						return;
					}
					if (!result.ok) {
						store.open({
							kind: "error",
							heading: t("dialog.move.failed"),
							sessionId: state.sessionId,
							title: state.title,
							message: result.data.message || t("trash.panel.failed", { message: result.status }),
						});
						return;
					}
					refreshSessionList(ctx);
					store.close();
					const movedTo = result.data.target && result.data.target.title ? result.data.target.title : "";
					toast.show(t("toast.moved", { workspace: movedTo }));
					return;
				}
				const result = await callHost("/delete", {
					sessionId: state.sessionId,
					displayTitle: state.title,
				});
				if (result.status === 409) {
					store.open({ kind: "running", sessionId: state.sessionId, title: state.title });
					return;
				}
				if (!result.ok) {
					store.open({
						kind: "error",
						sessionId: state.sessionId,
						title: state.title,
						message: result.data.message || t("trash.panel.failed", { message: result.status }),
					});
					return;
				}
				refreshSessionList(ctx);
				store.close();
				toast.show(t("toast.deleted"));
			};

			// 1. 会话菜单里的「删除会话」
			ctx.slots.inject("sidebar.workspaces.session.menu.item", () =>
				ctx.slots.register(
					{
						name: "sidebar.workspaces.session.menu.item",
						id: "dsh-session-delete.remove",
						order: MENU_ORDER,
						label: () => t("menu.delete"),
						locale: NS,
					},
					(slotProps) => h(SessionDeleteMenuRow, { ...slotProps, store, t }),
				),
			);

			// 2. 全屏浮层：确认框 / 运行中拦截 / 结果提示
			ctx.slots.inject("shell.overlay", () =>
				ctx.slots.register(
					{
						name: "shell.overlay",
						id: "dsh-session-delete.dialog",
						order: 0,
						locale: NS,
					},
					(slotProps) => h(SessionDeleteDialog, { ...slotProps, store, t, onConfirm }),
				),
			);

			// 删除 / 移动成功后只弹一条自动消失的提示，不再显示居中弹窗。
			ctx.slots.inject("shell.overlay", () =>
				ctx.slots.register(
					{
						name: "shell.overlay",
						id: "dsh-session-delete.toast",
						order: 1,
						locale: NS,
					},
					(slotProps) => h(SessionToast, { ...slotProps, store: toast }),
				),
			);

			// 3. 左栏图标 + 主面板：会话回收站
			ctx.slots.inject("sidebar.panellist", () =>
				ctx.slots.register(
					{
						name: "sidebar.panellist",
						id: PANEL_KEY,
						order: 5,
						label: () => t("panellist.label"),
						locale: NS,
					},
					(slotProps) => h(TrashIcon, { size: slotProps.size }),
				),
			);

			ctx.slots.inject("main", () =>
				ctx.slots.register(
					{ name: "main", key: PANEL_KEY, locale: NS },
					(slotProps) => h(TrashPanel, { ...slotProps, ctx, t }),
				),
			);
		}

		const exports_ = { name: "@local/dsh-session-delete", inject, apply };
		return exports_;
	},
});
