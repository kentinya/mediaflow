import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_TEST_UNKNOWN_MESSAGE,
  webhookTestFeedback,
  webhookTestReplyFailure,
} from "./notification-test-result";

function model(overrides: Record<string, unknown> = {}) {
  return {
    testId: "test-1",
    testEvidenceId: "evidence-1",
    webhookId: "ops-webhook",
    revisionId: "revision-active-1",
    revisionVersion: 3,
    revisionStatus: "active",
    outcome: "success" as const,
    category: "http_204",
    responseStatus: 204,
    message: "the Webhook endpoint returned HTTP 204",
    durableState: "no_delivery_created_no_configuration_change",
    retrySafe: true,
    nextAction: "no further action required",
    ...overrides,
  };
}

describe("Notification signed-test statements", () => {
  it("states the receiver's exact HTTP acceptance and the absent side effects", () => {
    const feedback = webhookTestFeedback(model());
    expect(feedback).toMatchObject({ tone: "success", passed: true });
    expect(feedback.message).toContain("接收端返回 HTTP 204");
    expect(feedback.message).toContain("未创建投递，也未更改配置");
  });

  it("keeps an unsent definition or deployment failure separate from a sent request", () => {
    expect(
      webhookTestFeedback(
        model({
          outcome: "failure",
          category: "invalid_definition",
          responseStatus: null,
        }),
      ).message,
    ).toContain("本次未发送请求");
    expect(
      webhookTestFeedback(
        model({
          outcome: "failure",
          category: "missing_secret",
          responseStatus: null,
        }),
      ).message,
    ).toContain("部署密钥");
  });

  it("states receiver refusals, transport failure and timeout truthfully", () => {
    expect(
      webhookTestFeedback(
        model({
          outcome: "failure",
          category: "http_403",
          responseStatus: 403,
        }),
      ).message,
    ).toContain("接收端返回 HTTP 403");
    expect(
      webhookTestFeedback(
        model({
          outcome: "failure",
          category: "http_429",
          responseStatus: 429,
        }),
      ).message,
    ).toContain("限流");
    expect(
      webhookTestFeedback(
        model({
          outcome: "failure",
          category: "http_503",
          responseStatus: 503,
        }),
      ).message,
    ).toContain("接收端返回 HTTP 503");
    const transport = webhookTestFeedback(
      model({
        outcome: "failure",
        category: "transport",
        responseStatus: null,
      }),
    );
    expect(transport.message).toContain("没有收到接收确认");
    const timeout = webhookTestFeedback(
      model({ outcome: "failure", category: "timeout", responseStatus: null }),
    );
    expect(timeout.message).toContain("接收端记录");
  });

  it("separates MediaFlow refusals from unknown replies", () => {
    expect(
      webhookTestReplyFailure(409, "configuration_version_conflict"),
    ).toMatchObject({
      signIn: false,
    });
    expect(webhookTestReplyFailure(404, "not_found")?.message).toContain(
      "已不在当前配置中",
    );
    expect(webhookTestReplyFailure(401, "unauthorized")).toMatchObject({
      signIn: true,
    });
    expect(webhookTestReplyFailure(403, "forbidden")?.message).toContain(
      "没有发送签名测试的权限",
    );
    expect(webhookTestReplyFailure(0, "transport_unavailable")).toBeNull();
    expect(webhookTestReplyFailure(500, "internal_error")).toBeNull();
    expect(webhookTestReplyFailure(200, "malformed_response")).toBeNull();
    expect(NOTIFICATION_TEST_UNKNOWN_MESSAGE).toContain("先核对接收端");
  });
});
