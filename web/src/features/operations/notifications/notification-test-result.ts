/**
 * The one bounded statement of a Webhook signature test.
 *
 * The signed-test service answers with its own outcome category and the HTTP
 * status the receiver returned. The card and the inventory turn that answer
 * into the operator's next step: a delivered request, a request MediaFlow did
 * not send, or a receiver refusal that may already have been processed. A
 * missing reply is never reported as a sent or failed test.
 */

import type { WebhookTestResultModel } from "../../../entities/operations/notification";

/** The fixed short statement of a successful test in the inventory. */
export const NOTIFICATION_LIST_TEST_SUCCESS_MESSAGE = "测试发送成功。";

/** The fixed short statement of a successful test in a form card. */
export const NOTIFICATION_FORM_TEST_SUCCESS_MESSAGE =
  "签名测试通过。未发布配置，也未创建投递。";

/** No confirmed result: the signed request may already have reached the receiver. */
export const NOTIFICATION_TEST_UNKNOWN_MESSAGE =
  "测试结果未知。签名请求可能已发送，请先核对接收端，再决定是否重测。不会自动重发。";

export type NotificationTestTone = "success" | "error" | "warning";

export interface NotificationTestFeedback {
  readonly tone: NotificationTestTone;
  /** The short mark beside the form's test button. */
  readonly passed: boolean;
  /**
   * Show the short mark. A configuration-version refusal sent no test at all,
   * so it keeps its own reason without claiming a failed signed test.
   */
  readonly mark?: boolean;
  /** The actionable statement the operator reads in place. */
  readonly message: string;
}

/** The exact receiver answer the signed test received. */
export function webhookTestFeedback(
  model: WebhookTestResultModel,
): NotificationTestFeedback {
  const status = model.responseStatus;
  const received = status === null ? null : `接收端返回 HTTP ${status}`;
  if (model.outcome === "success") {
    return {
      tone: "success",
      passed: true,
      message:
        received === null
          ? "签名测试通过，接收端已接收。未创建投递，也未更改配置。"
          : `签名测试通过：${received}。未创建投递，也未更改配置。`,
    };
  }
  if (model.category === "invalid_definition") {
    return {
      tone: "error",
      passed: false,
      message: "定义校验未通过，本次未发送请求。修正定义后再测试。",
    };
  }
  if (model.category === "missing_secret") {
    return {
      tone: "error",
      passed: false,
      message:
        "部署环境缺少该 Webhook 的签名密钥，本次未发送请求。补齐部署密钥后再测试。",
    };
  }
  if (model.category === "transport") {
    return {
      tone: "error",
      passed: false,
      message:
        "传输失败，没有收到接收确认。请核对接收地址、网络和接收端记录，再决定是否重测。",
    };
  }
  if (model.category === "timeout") {
    return {
      tone: "error",
      passed: false,
      message:
        "等待接收端响应超时，没有收到接收确认。请求可能已到达，请先核对接收端记录。",
    };
  }
  if (status === 429) {
    return {
      tone: "error",
      passed: false,
      message: `${received}（已限流）。请等待限流解除，再决定是否重测。`,
    };
  }
  if (status !== null && status >= 500) {
    return {
      tone: "error",
      passed: false,
      message: `${received}（接收端服务出错）。请检查接收端服务状态和记录，再决定是否重测。`,
    };
  }
  if (status !== null) {
    return {
      tone: "error",
      passed: false,
      message: `${received}。请求已送达接收端；请按接收端记录处理后再决定是否重测。`,
    };
  }
  return {
    tone: "error",
    passed: false,
    message:
      "接收端拒绝了这次签名请求，但没有返回 HTTP 状态。请核对接收端记录后再决定是否重测。",
  };
}

export interface NotificationTestReplyFailure {
  readonly message: string;
  readonly signIn: boolean;
}

/**
 * The explicit refusal of the test command itself: no request left MediaFlow.
 * `null` means the reply cannot prove that, so the test stays unknown.
 */
export function webhookTestReplyFailure(
  status: number,
  code: string,
): NotificationTestReplyFailure | null {
  if (status === 409 || code === "configuration_version_conflict") {
    return {
      message: "配置已更新，本次测试未发送。请读取最新配置后再决定是否测试。",
      signIn: false,
    };
  }
  if (
    code === "webhook_definition_not_found" ||
    code === "not_found" ||
    status === 404
  ) {
    return {
      message: "该定义已不在当前配置中，本次测试未发送。请核对最新清单。",
      signIn: false,
    };
  }
  if (status === 401) {
    return { message: "登录已过期，本次测试未发送。", signIn: true };
  }
  if (status === 403) {
    return {
      message: "当前账号没有发送签名测试的权限，本次测试未发送。",
      signIn: false,
    };
  }
  if (status === 400) {
    return {
      message:
        "测试请求未通过服务端校验，本次测试未发送。请核对标识符与当前配置。",
      signIn: false,
    };
  }
  if (status === 0 || status >= 500 || code === "transport_unavailable") {
    return null;
  }
  if (code === "malformed_response") {
    return null;
  }
  return {
    message: `测试没有执行（${code}）。请核对当前配置后再决定是否重测。`,
    signIn: false,
  };
}
