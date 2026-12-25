# dsh-session-delete

DeepSeek Harness 会话管理插件：给每个会话行的「…」菜单加两个动作——**删除会话**（进磁盘回收站，可恢复或彻底删除）和**移动到工作区**（把会话迁到另一个工作区，原分组立刻消失）。移除启动和回收站管理归这个插件一并负责。

## 它解决什么问题

宿主自带归档（archive），但没有删除。新建的会话无论属于哪个工作区，都会挂在侧栏里，
归档只是把它藏起来，日志、投影缓存、工作区成员记录依然留着。本插件把「彻底不要了」
这条路径补上。

## 行为

点会话行的「…」→ **删除会话**：

| 步骤 | 做什么 |
| --- | --- |
| 1 | 弹二次确认框，显示该会话标题 |
| 2 | 会话正在运行 → 直接拒绝，大字提示「会话正在进行中，无法执行删除！」，小字提示先停止会话 |
| 3 | 通过 `sessionPersistence.stat()` 拿到真实日志路径；拿不到就扫 `%DSH_HOME%\sessions\*\session-<uuid>\` |
| 4 | **先把会话逐出 live 会话表并广播 `session/disposed`**，宿主随即发出 `api-session/removed`，行立刻消失；并等 60ms 让宿主的 shutdown 记录落盘 |
| 5 | 把日志目录、`session_projcache` 里对应缓存文件**移动**到回收站条目目录（同盘 rename，跨盘回退复制+删除；`EPERM`/`EBUSY` 退避重试） |
| 6 | 再扫一遍原日志目录，清掉 shutdown 记录重建的残骸 |
| 7 | 从所有工作区 `detachSession`，并清掉归档/置顶记录；前端再调 `ctx.sessions.refresh()` 兜底重拉列表 |

顺序不能反：先移动文件再逐出会话，Windows 上会因写句柄占用报 `EPERM`，而且宿主会在
`session/disposed` 时把 shutdown 记录写回原路径，让刚删掉的目录复活。

删除成功后不再显示居中弹窗，只在窗口底部弹一条约 1.8 秒后自动消失的「删除成功，已移到回收站」提示，没有关闭按钮。

## 移动到工作区

点会话行的「…」→ **移动到工作区…**，在弹窗里选一个目标工作区后点「移动」：

1. 运行中的会话会被拒绝，并提示先停止会话。
2. 逐出 live 会话并等宿主写完退出记录（同删除）。
3. 解压日志的第一帧（会话 header），只改写其中的 `cwd` 字段，重新压缩后与其余帧拼回，先写临时文件再原子重命名。
4. 把整个会话日志目录从 `sessions/<原 projectKey>/<sessionId>/` 移到 `sessions/<目标 projectKey>/<sessionId>/`。
5. 更新工作区登记表里的 header 与路径，从原工作区摘除，再挂到目标工作区；最后 `ctx.sessions.refresh()` 重拉列表并弹「已移动到「目标工作区」」提示。

投影缓存（`storages/session_projcache`）按 cwd 哈希定位，header 的 `cwd` 改掉后旧缓存自然失效，无需手工搬。任何一步失败都会把日志和 header 还原到原处，并在弹窗里给出错误原文。

## 回收站

- 目录：`<DSH 安装目录>\session-trash\entries\`（默认跟随 `process.execPath`，因此换盘符安装也不会写死；
  可用环境变量 `DSH_SESSION_TRASH_DIR` 覆盖）。
- 条目名：`<YYYY-MM-DDTHHmmss>_<原会话标题前 60 字>_<uuid>_<6 位哈希>`。
  标题里的 `<>:"/\|?*` 与控制字符会被替换成空格，保证 Windows 路径合法。
- 每条目含 `meta.json`（`sessionId` / `title` / `deletedAt` / `logDir` / `hasLog` / `hasCache`）、
  移入的 `session/` 目录，以及投影缓存文件。
- 侧栏**图标行**里的回收站图标进入主面板，可**恢复**（还原到原工作区目录）、
  **彻底删除单条/多条**（多选）、**清空回收站**。

## 路由

Host 半挂在 `/api/dsh-session-delete`（`kind: 'prefix'`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/list` | 列出回收站条目 |
| POST | `/delete` | `{ sessionId, displayTitle }`，移入回收站 |
| GET | `/workspaces?sessionId=…` | 列出工作区及该会话是否属于它 |
| POST | `/move` | `{ sessionId, targetWorkspaceId }`，改 header 并迁目录、挂到目标工作区 |
| POST | `/restore` | `{ names: string[] }` |
| POST | `/purge` | `{ names: string[] }` |
| POST | `/empty` | 清空 |

同源校验与 `@dougen/dsh-deepseek-usage` 一致：只接受本机 Host、拒绝
`sec-fetch-site: cross-site`、`Origin` 必须与 `Host` 相同。

## 已知边界

- 会话是否「正在运行」取自 `ctx.agents.get(sessionId)?.status`，与侧栏状态灯同源。
- 子代理会话（`origin === 'subagent'`）被删时，宿主只会把它标记为不可用而不是移除行，
  这是宿主行为，插件不干预。
- 恢复只把文件放回原处并重新挂回原工作区；如果宿主进程里还留着同名 live 会话，
  需要刷新页面才看得到。

## 安装

这个包是本地目录安装（`link:`），不需要发布到 npm：

```powershell
git clone https://github.com/<你的用户名>/dsh-session-delete.git
```

然后在 DeepSeek Harness 里用 `plugin_manager` 以**绝对目录**安装：

```
action: install_bundle
target: <克隆下来的目录绝对路径>
```

返回 `application: applied` 即生效，刷新页面出现菜单项与侧栏图标。

### 改代码之后

必须 `remove_bundle` → `install_bundle` 才会加载新的 JS 模块代。
直接重装会返回 `already-installed` —— 管理器按包名判重，不看版本号。

## 卸载

```
action: remove_bundle
target: @local/dsh-session-delete
```

回收站目录不会自动删（里面有你的会话数据），要清自己删。

## 目录结构

```
package.json        插件清单：dsh.bundle.patch + dsh.client
cordis.patch.yml    往 profile 里 insert 一行
index.js            Host 半：/api/dsh-session-delete 路由、文件搬运、header 改写与跨工作区迁移
client.js           浏览器半：菜单项、确认框、回收站图标与主面板
locale/zh.json      插件列表里的中文名与说明
locale/en.json      同上，英文
icon.svg            插件图标（宿主面板用，矢量）
assets/icon-180.png 插件市场卡片图标（180×180 位图，市场只收位图）
```

## 上架插件市场

`dsh-market` 的条目文件放在 `awesome-dsh-plugin` 仓库的
`data/plugins/<owner>__<repo>.yml`，本仓库对应的内容见
[`market/CSH215__dsh-session-delete.yml`](market/CSH215__dsh-session-delete.yml)。

## License

MIT
