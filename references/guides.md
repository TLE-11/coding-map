# 增强导览

使用可信的本地 JSON 数据构建。基础地图沿用原来的命令。示例在仓库根目录执行，`node assets/guide-example.js` 可核对第 23 和第 24 小时的两种结果。

```bash
node scripts/build-map.mjs --data assets/guide-example.json --repo . --out /tmp/reservation
node scripts/render-map.mjs --html /tmp/reservation/book-reservation.html
node scripts/render-map.mjs --html /tmp/reservation/book-reservation.map-pickup-check.html
```

## 源码与子图

[示例 JSON](../assets/guide-example.json) 的 `collect` 卡引用[示例代码](../assets/guide-example.js)中的取书判断。以下字段放在 `docs[]` 中。

```json
{
  "id": "collect",
  "t": "什么时候到期",
  "body": "<p>恰好满 24 小时也算到期。</p>",
  "source": {"path":"assets/guide-example.js","start":7,"end":10,"symbol":"collect","highlight":[8,9]},
  "dependsOn": ["borrow","release"]
}
```

- `source` 可省略。路径相对显式指定的 `--repo`，不接受目录穿越、符号链接或 .git 内容。文件限 UTF-8 文本、4 MiB。支持 LF、CRLF 和 CR 换行，行号从 1 起，包含首尾，最多 200 行、64 KiB。可选的 `highlight` 是原始文件行号。可选的 `symbol` 查找完整方法名后接左括号的文本形式，声明、调用和注释均可能命中，需人工核对含义。
- 默认读当前工作区，记录 HEAD 和工作区状态。检查时会计入未跟踪文件。即使 Git 状态干净，本页引用了被忽略的本地文件时也会提示「工作区含未跟踪源码」。如需按提交复现，指定 `meta.ref` 从 Git 提交读文件，子图默认继承。版本、片段、行号与哈希会写进 HTML 和快照，生成前排除凭证及未获授权的内容。
- `child` 是一张完整的子地图对象，含独立 `meta`、页签图源、`tree/docs/tour`。各层 slug 不区分大小写且整组唯一。点卡片里的「进入子图」查看细节，顶部路径可跳回任一上层的原卡片。
- `dependsOn` 填本页直接依赖的其他卡片 ID。例中 `release` 变化也要复核 `collect`。工具沿显式依赖反向传播，子图的变化同时标到父卡。

## 场景演示

`tour` 负责串起主题。可选顶层 `scenarios` 负责对照不同输入的执行结果。下面截取一条路径的两步。

```json
[{"id":"expired","title":"满 24 小时到馆","tab":"over","steps":[
  {"node":"B","doc":"collect","text":"恰好在截止时刻到馆。","state":"24 = 24"},
  {"node":"D","doc":"release","text":"放回可借库存。","state":"可借 1 → 2 本"}
]}]
```

`id` 页内唯一，以字母或数字开头，其余可含下划线及连字符。`tab` 指向保留的 `over` 或 `flow` 流程图。`node` 是 Mermaid 节点 ID，`doc` 是本页卡片 ID，`text` 与可选的 `state` 为纯文本。相邻节点须有唯一直接有向边，使用默认边 ID，避免平行边。渲染脚本会检查真实 SVG 和每一步。数据变化由作者依据代码或测试填写，页面不会执行项目代码。

## 版本对比

使用 `--repo` 或 `--snapshot` 构建时同时生成 `<slug>.snapshot.json`。保留旧快照，在新目录构建。两版根 slug 必须相同，跨版本保留子图 slug 与卡片 ID。

复用快照的 `root` 时，修改根图的 `meta.ref` 会带动继承版本的子图。子图自己写了 `meta.ref` 就按指定版本读取。早期快照把继承值也保存了，复用前对照原始 JSON，只删掉需要跟随父图的子图上的 `meta.ref`。如果旧快照的单行中混入 CR，请从原始源码重新构建并核对导出范围。

原地重建时，`--force` 会对照旧根页里的文件清单和哈希，清理本次不再生成的子页、改前页和快照。旧版没有清单且发现残留，或待清理的文件已被改动时，构建会在覆盖前停止并提示文件名。此时请使用新目录，核对旧文件后再决定如何处理。换成不同的输出文件名会保留旧图。在不区分大小写的磁盘上，仅改变大小写会沿用原文件名。

写入中途报错时，构建器恢复已替换或移走的文件，回滚失败会保留备份并提示路径。若新版已写入但旧备份清理失败，命令会报错并给出残留目录，处理前请勿分享整个目录。请避免同时写入同一目录。进程被强制终止时无法保证回滚。

```bash
node scripts/build-map.mjs --data current.json --repo . --before old.snapshot.json --out /tmp/compare
```

点击「看改前」或「看改后」切换，新增卡片在改后标注，删除项在改前标注。两边根据卡片内容、源码、子图和显式依赖标记变化。修改子图的 `meta.h1` 会改变父卡显示的链接文字，因此也会标记父卡及其上游。只有图形排版或导览文字变化时，卡片数可以为零。

## 增量更新

```bash
node scripts/build-map.mjs --check old.snapshot.json --repo . > check.json
# 退出码为 2 时，取出 review 对象，逐卡核对并编辑 review.json
jq '.review' check.json > review.json
```

1. `--check` 对照当前工作区的引用区间。退出码 0 表示片段未变，2 表示需要复核，1 表示命令或输入错误。移动、删除、行号漂移也需要复核。未引用的代码和未声明的依赖不在检查范围内。
2. 查看 `affected` 中的原因，按 `review` 列出的卡片逐一复核。可手动复制这个对象，或使用上面的 `jq` 命令。比如只改了 `release` 的实现，上游 `collect` 的说明仍然成立，保留它的空对象。直接变动的卡片必须保留本次检查给出的 `expectedHash`，即使说明沿用原文也一样。下面的哈希仅为示例。

```json
{"book-reservation":{"docs":{
  "release":{
    "expectedHash":"322ccf91f8cc246b84d19025d3d27565ed3fc140ec0db0e053787e221feb474d",
    "body":"<p>到期后恢复一本可借库存。</p>"
  },
  "collect":{}
}}}
```

3. 片段移位或 `expectedHash` 为 `null` 时，先在补丁中填入完整的新 `source`，再运行 `node scripts/build-map.mjs --check old.snapshot.json --repo . --data review.json`。命令只采纳草稿中的源码位置，按新区间给出新的 `review`。重新核对后再填写说明。
4. 复核完再运行 `--update`。它会检查卡片范围和实际写入的片段。卡片多写、漏写、缺少必需的哈希或片段再变都会失败。旧补丁没有哈希时，重新执行 `--check` 并复核。新页和新快照都读取当前工作区，旧页仍用旧快照。

```bash
node scripts/build-map.mjs --update old.snapshot.json --data review.json --repo . --out /tmp/reviewed
```

补丁可以替换 `t/body/f/b/source/dependsOn`。需要同步修改时，可整体替换本页图源、`tour`、`scenarios` 和 `meta` 下的副标题、摘要、统计及欢迎内容。结构增删用完整 JSON 与 `--before`。后续以最新快照的 `root` 作为完整数据，避免用旧稿覆盖已复核内容。

## 搜索和分享

在本页工程树搜索框查节点、图中文字、卡片、所选源码、导览或场景。可搜流程图的分组标题、时序图的参与方和循环条件。源码按行匹配，点击结果会展开并高亮命中行。

网页模式复制带位置的链接。离线模式复制文件名与位置，例如 `book-reservation.html#scenario=expired&step=2`，读者打开同版同名页面，粘贴到搜索框按回车。多行共用一张卡时，同版链接可定位到选中的树行。旧链接没有行序号，默认定位第一行。跨版本切换时只复用稳定的卡片 ID、页签和源码展开状态。

分享离线地图时，按本次构建返回的 `pages` 选取页面，保留同级 `vendor/`。快照供本地维护，不必随地图分发。
