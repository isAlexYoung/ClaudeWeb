# 研究模式综合验收记录

本次检查对应开发规划 §11.1 的 R-01 至 R-09。验证范围为预览版发布前的本地工作区。测试使用[模拟实验数据](../examples/research/)、临时 SQLite 和受控模型返回值。没有向真实模型提交材料，也没有使用用户的 CMCP 配对。

| 编号 | 已验证的行为 | 测试依据 |
| --- | --- | --- |
| R-01 | 两份文献与 CSV 缺一个单位时停在单位确认，模型请求数为零。模型把振动速度均值 4 写成 40 时，保留可编辑草稿，显示行号、列名与两项数值。纠正后可保存，无额外模型请求。 | acceptance、ResearchReportBridge |
| R-02 | 关闭桌面页，在独立手机视口和第二个窗口同时批准。一次成功，一次修订号冲突，只有一次正文调用。旧窗口保留未提交的编辑。 | acceptance、ResearchReportBridge、Chrome 隔离会话 |
| R-03 | 分别在排队、运行中、校验后即将写入、等待审批时退出子进程，重新打开同一数据库。排队任务只领取一次，运行和未提交的校验结果暂停，保留审批后的大纲，待审批状态保持。 | acceptance、fixtures/restart、plan-runner |
| R-04 | 预期图片缺失、写入工具出现但文件未变化、输入变化后复制回旧成果均暂停，指出文件，未启动下游步骤。 | artifacts |
| R-05 | 更换 CSV 后重新审核并生成文稿，均值由 4 变为 5。只改配色保留文稿和数值，无新增模型调用。另用 Python 重放图表并检查数据篡改及缺失值断线。 | acceptance、artifacts、preview7 |
| R-06 | 编辑器运行中手改的内容被后续写入覆盖时，暂停并保留副本。比较、恢复后，被覆盖的另一份也能读回。比较后文件变化会拒绝恢复，过期返修不覆盖新版本。 | artifacts、ResearchReportBridge |
| R-07 | 模拟检索离线、题录缺 DOI 和模型限额，限制临时 SQLite 页数触发写满。错误分别提示，已生成的版本可读，不循环调用模型。 | acceptance、preview7、workflow |
| R-08 | 两个独立数据库间迁移。原件、筛选决定、引用、报告版本和已归档文件可读。恢复后不续跑、无执行参数或原设备授权，调整颜色后仍须重新审核。另测 CMCP 撤权和离线状态。 | preview7、acceptance、auth.service、mcp-connection-status |
| R-09 | 指令文本只进入材料数据，模型调用禁用工具、MCP 与钩子。异常压缩包、越界条目、宏、公式、危险路径及文件链接被拒绝。 | acceptance、side-chat-runtime、workflow、artifacts |

## 测试结果

| 环境 | 结果 |
| --- | --- |
| Windows 前端全量 | 248 个文件，1,645 项通过 |
| Windows 服务端全量 | 1,063 项通过，8 项失败，15 项跳过。并发度设为 4。随后另补一项过期返修测试，包含在下方专项内 |
| Windows 研究、认证、连接专项 | 51 项通过，1 项按平台跳过 |
| WSL Debian 12，Node 22.23.2 | 研究、授权和连接专项，以及 Windows 出现失败的六个文件，共 91 项通过。使用本机已有开发依赖及离线补齐的依赖 |
| 工程检查 | 前后端类型检查、生产构建、差异空白检查通过。静态检查 214 个警告，构建有 CSS 压缩、资源大小与浏览器兼容数据警告 |

Windows 的八项失败分布在 Agent 续接会话、项目路径、Git 差异路径与桌面缓存清理。使用同一套依赖在未修改的 `5ad24e3` 上复跑涉及的六个测试文件，39 项中有相同的八项失败。未修改无关模块或放宽其断言。

## 证据边界

- 手机视口采用 Chrome 的 390 像素宽触摸模拟。模型和外部检索使用受控响应，浏览器验证使用真实研究组件和临时数据库，宿主登录与模型接口由测试环境提供。
- 数字核验仅适用于列名、指标和取值能明确匹配的描述与表格。不能替代事实审阅。完全相同的重算结果也可能需要人工核对。
- 磁盘测试限制单个临时数据库的页数，未占满宿主磁盘。迁移未连接两台真实 VPS，未进行真实离线设备再授权。正式发布前仍应在目标部署中验证真实手机、模型、反向代理上传限制和跨机授权。
- 运行中的手改保护覆盖内置编辑器保存的已知输入和预期输出。外部程序在两次检查之间写入后又覆盖的内容无法保证找回。

## 复跑

在 `app` 目录使用已安装的开发依赖。子进程测试依赖 Node 和 tsx，表格、文档及复现测试需要 Python 3。

```sh
npx --no-install tsx --tsconfig server/tsconfig.json --test --test-concurrency=2 "server/modules/research/tests/*.test.ts" server/modules/websocket/tests/chat-research-run.test.ts server/modules/providers/tests/side-chat-runtime.test.ts server/modules/providers/tests/mcp-connection-status.test.ts server/modules/auth/tests/auth.service.test.ts server/modules/cmcp/tests/cmcp.service.test.ts
npm run test:client -- src/modules/research/tests
```
