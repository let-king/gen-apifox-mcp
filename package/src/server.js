#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const SERVER_NAME = "apifox-openapi-bridge";
const SERVER_VERSION = "0.1.0";

const config = parseArgs(process.argv.slice(2));
const historyDir = path.resolve(config.historyDir || ".openapi-history");

const tools = [
  {
    name: "get_generation_prompt",
    description:
      "Return a strict prompt that guides the user's AI to extract API requirements and produce a consistent OpenAPI document.",
    inputSchema: {
      type: "object",
      properties: {
        apiStyle: {
          type: "string",
          enum: ["rest", "rpc"],
          default: "rest"
        },
        locale: {
          type: "string",
          enum: ["zh-CN", "en-US"],
          default: "zh-CN"
        }
      }
    }
  },
  {
    name: "get_openapi_template",
    description: "Return a minimal OpenAPI 3.0.3 template with standard response, error, pagination, and auth components.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        version: { type: "string", default: "1.0.0" },
        serverUrl: { type: "string", default: "https://api.example.com" }
      }
    }
  },
  {
    name: "validate_openapi",
    description: "Validate an OpenAPI JSON object for required fields and common structural mistakes.",
    inputSchema: {
      type: "object",
      required: ["openapi"],
      properties: {
        openapi: { type: "object" }
      }
    }
  },
  {
    name: "review_openapi",
    description: "Review an OpenAPI document against the bridge's API design rules and return actionable findings.",
    inputSchema: {
      type: "object",
      required: ["openapi"],
      properties: {
        openapi: { type: "object" }
      }
    }
  },
  {
    name: "normalize_openapi",
    description:
      "Normalize an OpenAPI document by adding missing operationId values, default tags, and standard error responses.",
    inputSchema: {
      type: "object",
      required: ["openapi"],
      properties: {
        openapi: { type: "object" }
      }
    }
  },
  {
    name: "save_openapi",
    description: "Save an OpenAPI document into the local history directory for traceability.",
    inputSchema: {
      type: "object",
      required: ["openapi"],
      properties: {
        openapi: { type: "object" },
        filename: { type: "string" }
      }
    }
  },
  {
    name: "import_openapi_to_apifox",
    description:
      "Import an OpenAPI document into Apifox through a configurable import URL. Use dryRun first unless the user confirms.",
    inputSchema: {
      type: "object",
      required: ["openapi"],
      properties: {
        openapi: { type: "object" },
        dryRun: { type: "boolean", default: true },
        overwrite: { type: "boolean", default: false },
        importUrl: { type: "string" }
      }
    }
  }
];

const handlers = {
  get_generation_prompt: ({ apiStyle = "rest", locale = "zh-CN" }) => ({
    prompt: buildGenerationPrompt(apiStyle, locale),
    recommendedFlow: [
      "先根据需求文档提取 modules、entities、roles、workflows、apiCandidates、uncertainties。",
      "再生成 OpenAPI 3.0.3 JSON。",
      "调用 validate_openapi 校验。",
      "调用 review_openapi 做设计评审。",
      "用户确认后调用 import_openapi_to_apifox，第一次必须 dryRun=true。"
    ]
  }),
  get_openapi_template: ({ title = "Generated API", version = "1.0.0", serverUrl = "https://api.example.com" }) =>
    buildTemplate(title, version, serverUrl),
  validate_openapi: ({ openapi }) => validateOpenapi(openapi),
  review_openapi: ({ openapi }) => reviewOpenapi(openapi),
  normalize_openapi: ({ openapi }) => ({
    openapi: normalizeOpenapi(openapi),
    notes: [
      "已补齐缺失的 operationId。",
      "已为缺少 tags 的接口添加默认 tag。",
      "已为缺少 400/401/500 响应的接口补充通用响应引用。"
    ]
  }),
  save_openapi: ({ openapi, filename }) => saveOpenapi(openapi, filename),
  import_openapi_to_apifox: ({ openapi, dryRun = true, overwrite = false, importUrl }) =>
    importOpenapiToApifox({ openapi, dryRun, overwrite, importUrl })
};

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buffer += chunk;
  let newlineIndex = buffer.indexOf("\n");
  while (newlineIndex >= 0) {
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (line) {
      handleMessage(line).catch(error => writeError(null, -32603, error.message));
    }
    newlineIndex = buffer.indexOf("\n");
  }
});

async function handleMessage(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    writeError(null, -32700, "Invalid JSON-RPC message.");
    return;
  }

  const { id, method, params } = message;
  if (method === "initialize") {
    writeResult(id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
    });
    return;
  }

  if (method === "notifications/initialized") {
    return;
  }

  if (method === "tools/list") {
    writeResult(id, { tools });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    const handler = handlers[name];
    if (!handler) {
      writeError(id, -32601, `Unknown tool: ${name}`);
      return;
    }
    try {
      const result = await handler(args);
      writeResult(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ],
        isError: false
      });
    } catch (error) {
      writeResult(id, {
        content: [{ type: "text", text: error.message }],
        isError: true
      });
    }
    return;
  }

  if (id !== undefined) {
    writeError(id, -32601, `Unsupported method: ${method}`);
  }
}

function parseArgs(args) {
  const parsed = {
    token: process.env.APIFOX_TOKEN,
    projectId: process.env.APIFOX_PROJECT_ID,
    importUrl: process.env.APIFOX_IMPORT_URL,
    historyDir: process.env.OPENAPI_HISTORY_DIR
  };

  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    const value = args[i + 1];
    if (!key.startsWith("--")) continue;
    i += 1;
    if (key === "--token") parsed.token = value;
    if (key === "--project-id") parsed.projectId = value;
    if (key === "--import-url") parsed.importUrl = value;
    if (key === "--history-dir") parsed.historyDir = value;
  }
  return parsed;
}

function buildGenerationPrompt(apiStyle, locale) {
  const zh = locale === "zh-CN";
  if (!zh) {
    return [
      "You are a senior API architect. Convert the user's requirement document into a production-ready OpenAPI 3.0.3 JSON document.",
      `API style: ${apiStyle}.`,
      "First extract modules, entities, roles, workflows, API candidates, data models, and uncertainties.",
      "Use kebab-case paths, lowerCamelCase field names, and operationId in module_action_resource format.",
      "All responses must use { code, message, data, requestId }. Pagination must use { page, pageSize, total, items }.",
      "Do not invent business fields not implied by the requirement. Put unresolved questions in x-questions.",
      "Return JSON only, without Markdown fences."
    ].join("\n");
  }

  return [
    "你是资深后端 API 架构师。请把用户提供的需求文档转换为可导入 Apifox 的 OpenAPI 3.0.3 JSON。",
    `接口风格：${apiStyle}。`,
    "生成前先在内部完成需求拆解：modules、entities、userRoles、workflows、apiCandidates、dataModels、uncertainties。",
    "路径使用 kebab-case，例如 /user-profiles/{userId}；字段使用 lowerCamelCase；operationId 使用 module_action_resource。",
    "所有响应必须统一为 { code, message, data, requestId }。",
    "分页统一为 { page, pageSize, total, items }。",
    "认证默认使用 Bearer Token，除登录、注册、公开查询等接口外都应引用 bearerAuth。",
    "错误响应至少包含 400、401、500；业务错误码写入 components.schemas.ErrorResponse 或 x-error-codes。",
    "不要编造需求中没有依据的业务字段。不确定的问题写入根级 x-questions。",
    "最终只输出 JSON，不要输出 Markdown 代码块。"
  ].join("\n");
}

function buildTemplate(title, version, serverUrl) {
  return {
    openapi: "3.0.3",
    info: {
      title,
      version
    },
    servers: [{ url: serverUrl }],
    tags: [],
    paths: {},
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT"
        }
      },
      schemas: {
        StandardResponse: {
          type: "object",
          required: ["code", "message", "data", "requestId"],
          properties: {
            code: { type: "integer", example: 0 },
            message: { type: "string", example: "success" },
            data: { nullable: true },
            requestId: { type: "string", example: "req_123456" }
          }
        },
        ErrorResponse: {
          type: "object",
          required: ["code", "message", "requestId"],
          properties: {
            code: { type: "integer", example: 400001 },
            message: { type: "string", example: "Invalid request" },
            data: { nullable: true },
            requestId: { type: "string", example: "req_123456" }
          }
        },
        PageResult: {
          type: "object",
          required: ["page", "pageSize", "total", "items"],
          properties: {
            page: { type: "integer", minimum: 1, example: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 200, example: 20 },
            total: { type: "integer", minimum: 0, example: 0 },
            items: { type: "array", items: {} }
          }
        }
      },
      responses: {
        BadRequest: {
          description: "Bad request",
          content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
        },
        Unauthorized: {
          description: "Unauthorized",
          content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
        },
        InternalServerError: {
          description: "Internal server error",
          content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
        }
      }
    },
    "x-questions": []
  };
}

function validateOpenapi(openapi) {
  const errors = [];
  const warnings = [];

  if (!isObject(openapi)) errors.push("OpenAPI document must be an object.");
  if (!openapi?.openapi) errors.push("Missing required field: openapi.");
  if (openapi?.openapi && !String(openapi.openapi).startsWith("3.")) {
    errors.push(`Only OpenAPI 3.x is supported in this MVP. Received: ${openapi.openapi}`);
  }
  if (!isObject(openapi?.info)) errors.push("Missing required object: info.");
  if (!openapi?.info?.title) errors.push("Missing required field: info.title.");
  if (!openapi?.info?.version) errors.push("Missing required field: info.version.");
  if (!isObject(openapi?.paths)) errors.push("Missing required object: paths.");

  for (const [route, item] of Object.entries(openapi?.paths || {})) {
    if (!route.startsWith("/")) errors.push(`Path must start with "/": ${route}`);
    if (/[A-Z_]/.test(route)) warnings.push(`Path should use kebab-case and lowercase: ${route}`);
    if (!isObject(item)) {
      errors.push(`Path item must be an object: ${route}`);
      continue;
    }
    for (const [method, operation] of Object.entries(item)) {
      if (!isHttpMethod(method)) continue;
      const where = `${method.toUpperCase()} ${route}`;
      if (!isObject(operation)) errors.push(`${where} operation must be an object.`);
      if (!operation.summary) warnings.push(`${where} is missing summary.`);
      if (!operation.operationId) warnings.push(`${where} is missing operationId.`);
      if (!isObject(operation.responses)) errors.push(`${where} is missing responses.`);
      if (operation.responses && !operation.responses["200"] && !operation.responses["201"] && !operation.responses.default) {
        warnings.push(`${where} should define a success response: 200, 201, or default.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary: summarizeOpenapi(openapi)
  };
}

function reviewOpenapi(openapi) {
  const findings = [];
  const operations = listOperations(openapi);

  if (operations.length === 0) {
    findings.push(finding("error", "No API operations found.", "paths"));
  }

  for (const op of operations) {
    if (!op.operation.operationId) {
      findings.push(finding("warning", "Missing operationId.", op.pointer));
    } else if (!/^[a-z][a-zA-Z0-9]*_[a-z][a-zA-Z0-9]*_[a-z][a-zA-Z0-9]*$/.test(op.operation.operationId)) {
      findings.push(finding("warning", "operationId should use module_action_resource format.", op.pointer));
    }

    if (!Array.isArray(op.operation.tags) || op.operation.tags.length === 0) {
      findings.push(finding("warning", "Operation should include at least one tag for Apifox grouping.", op.pointer));
    }

    if (!hasStandardResponseShape(op.operation)) {
      findings.push(finding("warning", "Success response should follow { code, message, data, requestId }.", op.pointer));
    }

    for (const status of ["400", "401", "500"]) {
      if (!op.operation.responses?.[status]) {
        findings.push(finding("info", `Consider adding standard ${status} error response.`, op.pointer));
      }
    }
  }

  return {
    passed: findings.every(item => item.level !== "error"),
    findings,
    summary: summarizeOpenapi(openapi)
  };
}

function normalizeOpenapi(openapi) {
  const cloned = structuredClone(openapi);
  cloned.components ||= {};
  cloned.components.responses ||= {};
  cloned.components.schemas ||= {};
  cloned.components.responses.BadRequest ||= buildTemplate("tmp", "1.0.0", "https://api.example.com").components.responses.BadRequest;
  cloned.components.responses.Unauthorized ||= buildTemplate("tmp", "1.0.0", "https://api.example.com").components.responses.Unauthorized;
  cloned.components.responses.InternalServerError ||=
    buildTemplate("tmp", "1.0.0", "https://api.example.com").components.responses.InternalServerError;
  cloned.components.schemas.ErrorResponse ||= buildTemplate("tmp", "1.0.0", "https://api.example.com").components.schemas.ErrorResponse;

  for (const { route, method, operation } of listOperations(cloned)) {
    operation.tags ||= [inferTag(route)];
    operation.operationId ||= buildOperationId(route, method);
    operation.responses ||= {};
    operation.responses["400"] ||= { $ref: "#/components/responses/BadRequest" };
    operation.responses["401"] ||= { $ref: "#/components/responses/Unauthorized" };
    operation.responses["500"] ||= { $ref: "#/components/responses/InternalServerError" };
  }

  return cloned;
}

function saveOpenapi(openapi, filename) {
  const validation = validateOpenapi(openapi);
  if (!validation.valid) {
    throw new Error(`OpenAPI is invalid: ${validation.errors.join("; ")}`);
  }

  fs.mkdirSync(historyDir, { recursive: true });
  const safeName = filename || `${new Date().toISOString().replace(/[:.]/g, "-")}.openapi.json`;
  const fullPath = path.join(historyDir, path.basename(safeName));
  fs.writeFileSync(fullPath, `${JSON.stringify(openapi, null, 2)}\n`, "utf8");

  return {
    saved: true,
    path: fullPath,
    summary: validation.summary
  };
}

async function importOpenapiToApifox({ openapi, dryRun, overwrite, importUrl }) {
  const normalized = normalizeOpenapi(openapi);
  const validation = validateOpenapi(normalized);
  const review = reviewOpenapi(normalized);
  const targetUrl = importUrl || config.importUrl;

  const report = {
    dryRun,
    projectId: config.projectId || null,
    importUrl: targetUrl || null,
    overwrite,
    validation,
    review,
    summary: summarizeOpenapi(normalized)
  };

  if (!validation.valid) {
    return { imported: false, reason: "validation_failed", report };
  }

  if (dryRun) {
    return {
      imported: false,
      reason: "dry_run",
      message: "Dry run completed. Confirm with the user before calling again with dryRun=false.",
      report
    };
  }

  if (!config.token) {
    return { imported: false, reason: "missing_token", message: "Set --token or APIFOX_TOKEN.", report };
  }
  if (!config.projectId) {
    return { imported: false, reason: "missing_project_id", message: "Set --project-id or APIFOX_PROJECT_ID.", report };
  }
  if (!targetUrl) {
    return {
      imported: false,
      reason: "missing_import_url",
      message:
        "Set --import-url or APIFOX_IMPORT_URL to the Apifox OpenAPI import endpoint used by your workspace. The MVP keeps the endpoint configurable because Apifox import APIs can differ by deployment/version.",
      report
    };
  }

  const response = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.token}`
    },
    body: JSON.stringify({
      projectId: config.projectId,
      overwrite,
      openapi: normalized
    })
  });

  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Keep non-JSON responses readable.
  }

  return {
    imported: response.ok,
    status: response.status,
    response: body,
    report
  };
}

function summarizeOpenapi(openapi) {
  const operations = listOperations(openapi);
  const tags = new Set();
  for (const op of operations) {
    for (const tag of op.operation.tags || []) tags.add(tag);
  }
  return {
    title: openapi?.info?.title || null,
    version: openapi?.info?.version || null,
    pathCount: Object.keys(openapi?.paths || {}).length,
    operationCount: operations.length,
    tags: [...tags]
  };
}

function listOperations(openapi) {
  const operations = [];
  for (const [route, item] of Object.entries(openapi?.paths || {})) {
    if (!isObject(item)) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!isHttpMethod(method)) continue;
      operations.push({
        route,
        method,
        operation,
        pointer: `paths.${route}.${method}`
      });
    }
  }
  return operations;
}

function hasStandardResponseShape(operation) {
  const success = operation.responses?.["200"] || operation.responses?.["201"] || operation.responses?.default;
  const schema = success?.content?.["application/json"]?.schema;
  if (!schema) return false;
  if (schema.$ref?.includes("StandardResponse")) return true;
  const props = schema.properties || {};
  return ["code", "message", "data", "requestId"].every(key => Object.hasOwn(props, key));
}

function inferTag(route) {
  return route.split("/").filter(Boolean)[0] || "default";
}

function buildOperationId(route, method) {
  const parts = route.split("/").filter(Boolean);
  const module = toCamel((parts[0] || "default").replace(/[{}]/g, ""));
  const resource = toCamel((parts.at(-1) || "resource").replace(/[{}]/g, ""));
  const action = methodToAction(method);
  return `${module}_${action}_${resource}`;
}

function methodToAction(method) {
  return {
    get: "get",
    post: "create",
    put: "replace",
    patch: "update",
    delete: "delete"
  }[method] || method;
}

function toCamel(input) {
  return input
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part, index) => {
      const lower = part.toLowerCase();
      return index === 0 ? lower : `${lower[0].toUpperCase()}${lower.slice(1)}`;
    })
    .join("");
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHttpMethod(method) {
  return ["get", "post", "put", "patch", "delete", "head", "options", "trace"].includes(method);
}

function finding(level, message, location) {
  return { level, message, location };
}

function writeResult(id, result) {
  writeJson({ jsonrpc: "2.0", id, result });
}

function writeError(id, code, message) {
  writeJson({ jsonrpc: "2.0", id, error: { code, message } });
}

function writeJson(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}
