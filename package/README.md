# apifox-openapi-bridge

本项目是一个本地 MCP MVP，用来把“用户自己的 AI 工具”生成 OpenAPI 的过程收敛成稳定流程：

```text
需求文档 -> AI 拆接口 -> OpenAPI 3.0.3 -> MCP 校验/评审/规范化 -> 导入 Apifox
```

## 已实现工具

- `get_generation_prompt`：给用户 AI 的规范提示词，约束接口风格、响应结构、命名规则。
- `get_openapi_template`：返回标准 OpenAPI 模板。
- `validate_openapi`：检查 OpenAPI 基础合法性。
- `review_openapi`：检查接口设计规范。
- `normalize_openapi`：补齐 `operationId`、`tags`、通用错误响应。
- `save_openapi`：保存 OpenAPI 到本地历史目录。
- `import_openapi_to_apifox`：导入入口，支持 `dryRun`，正式导入需要配置导入 URL。

## 本地运行

```bash
npm start
```

## MCP 配置示例

开发期可以直接用本地路径：

```json
{
  "mcpServers": {
    "apifox-openapi-bridge": {
      "command": "node",
      "args": [
        "/Users/famac/Documents/Codex/2026-07-06/wo-xi/work/apifox-openapi-bridge/src/server.js",
        "--token",
        "YOUR_APIFOX_TOKEN",
        "--project-id",
        "YOUR_APIFOX_PROJECT_ID",
        "--import-url",
        "YOUR_APIFOX_OPENAPI_IMPORT_ENDPOINT"
      ]
    }
  }
}
```

发布成 npm 包后可以改成：

```json
{
  "mcpServers": {
    "apifox-openapi-bridge": {
      "command": "npx",
      "args": [
        "-y",
        "apifox-openapi-bridge@latest",
        "--token",
        "YOUR_APIFOX_TOKEN",
        "--project-id",
        "YOUR_APIFOX_PROJECT_ID",
        "--import-url",
        "YOUR_APIFOX_OPENAPI_IMPORT_ENDPOINT"
      ]
    }
  }
}
```

也可以通过环境变量配置：

```bash
APIFOX_TOKEN=xxx
APIFOX_PROJECT_ID=xxx
APIFOX_IMPORT_URL=https://your-import-endpoint
OPENAPI_HISTORY_DIR=.openapi-history
```

## 推荐给用户 AI 的工作流

```text
请先调用 get_generation_prompt 获取接口生成规范。
然后根据我的需求文档生成 OpenAPI 3.0.3 JSON。
生成后调用 validate_openapi。
如果有问题，先修复。
再调用 review_openapi。
用户确认后，先用 dryRun=true 调用 import_openapi_to_apifox。
确认无误后，再 dryRun=false 正式导入。
```

## 关于 Apifox 导入 URL

这个 MVP 把 Apifox 的导入接口做成 `--import-url` 配置项。原因是不同团队可能使用不同的 Apifox 版本、私有化部署或第三方导入 MCP。

正式导入时，本服务会向该 URL 发送：

```json
{
  "projectId": "YOUR_APIFOX_PROJECT_ID",
  "overwrite": false,
  "openapi": {}
}
```

请求头：

```text
Authorization: Bearer YOUR_APIFOX_TOKEN
Content-Type: application/json
```

如果你后续确认了 Apifox 官方导入接口的固定路径，只需要把该路径配置成 `--import-url`，或者在 `src/server.js` 中把默认值固化即可。
