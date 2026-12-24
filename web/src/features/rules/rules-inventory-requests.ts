import { queryOptions } from "@tanstack/react-query";
import type { RecognitionConfigurationRow } from "../../entities/rules/recognition-configuration";
import type {
  RuleInventoryItem,
  RulesPolicyFamily,
  RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
} from "../../shared/api/recognition-configuration-api";
import { fetchRulesInventory } from "../../shared/api/rules-workspace-api";
import {
  activeOf,
  dedupeRows,
  RULES_PAGE_LIMIT,
  RulesCatalogError,
  type RulesActive,
  type RulesSection,
} from "./rules-inventory-model";

export async function readRecognitionFirst(ownerToken: string | null) {
  const response = await fetchRecognitionConfigurations(ownerToken, {
    limit: RULES_PAGE_LIMIT,
  });
  if (!response.ok) {
    throw new RulesCatalogError(
      response.status === 401
        ? "unauthorized"
        : response.status === 403
          ? "forbidden"
          : "unavailable",
      response.status,
      response.code,
    );
  }
  const model = response.model;
  return {
    active: activeOf(model.active),
    rows: dedupeRows(model.items),
    canManage: model.canManage === true,
    hasMore: model.hasMore === true,
    nextAfter: model.nextAfter ?? null,
  };
}

export function rulesSidebarReadOptions(token: string | null, id: string) {
  return queryOptions({
    queryKey: ["rules.recognition-sidebar", token, id] as const,
    queryFn: () => readRecognitionFirst(token),
    retry: false,
  });
}

export async function readPolicyFirst(
  ownerToken: string | null,
  family: RulesPolicyFamily,
): Promise<{
  readonly active: RulesActive | null;
  readonly rows: RuleInventoryItem[];
  readonly model: RulesWorkspaceModel;
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
}> {
  const model = await fetchRulesInventory(ownerToken, {
    family,
    limit: RULES_PAGE_LIMIT,
  });
  return {
    active: model.active === null ? null : activeOf(model.active),
    rows: model.available ? dedupeRows(model.sections[family]) : [],
    model,
    hasMore: model.hasMore === true,
    nextAfter: model.nextAfter ?? null,
  };
}

export async function readPolicyAfter(
  ownerToken: string | null,
  family: RulesPolicyFamily,
  after: string,
) {
  const model = await fetchRulesInventory(ownerToken, {
    family,
    limit: RULES_PAGE_LIMIT,
    after,
  });
  if (!model.available || model.active === null) {
    throw new RulesCatalogError("unavailable");
  }
  return {
    active: activeOf(model.active),
    rows: dedupeRows(model.sections[family]),
    model,
    hasMore: model.hasMore === true,
    nextAfter: model.nextAfter ?? null,
  };
}

export async function readRecognitionAfter(
  ownerToken: string | null,
  after: string,
) {
  const response = await fetchRecognitionConfigurations(ownerToken, {
    limit: RULES_PAGE_LIMIT,
    after,
  });
  if (!response.ok) {
    throw new RulesCatalogError(
      response.status === 401
        ? "unauthorized"
        : response.status === 403
          ? "forbidden"
          : "unavailable",
      response.status,
      response.code,
    );
  }
  const model = response.model;
  return {
    active: activeOf(model.active),
    rows: dedupeRows(model.items),
    canManage: model.canManage === true,
    hasMore: model.hasMore === true,
    nextAfter: model.nextAfter ?? null,
  };
}

export async function readExactRow(
  ownerToken: string | null,
  targetSection: RulesSection,
  id: string,
): Promise<{
  readonly active: RulesActive;
  readonly row: RuleInventoryItem | RecognitionConfigurationRow | null;
} | null> {
  if (targetSection === "recognition") {
    const response = await fetchRecognitionConfiguration(ownerToken, id);
    if (!response.ok) {
      if (response.status === 404) return null;
      throw new RulesCatalogError(
        response.status === 401
          ? "unauthorized"
          : response.status === 403
            ? "forbidden"
            : "unavailable",
        response.status,
        response.code,
      );
    }
    const { active, object } = response.model;
    return {
      active: activeOf(active),
      row: {
        id: object.id,
        name: object.name,
        enabled: object.enabled,
      },
    };
  }
  const model = await fetchRulesInventory(ownerToken, {
    family: targetSection,
    id,
  });
  if (!model.available || model.active === null) {
    throw new RulesCatalogError("unavailable");
  }
  return {
    active: activeOf(model.active),
    row: model.sections[targetSection][0] ?? null,
  };
}
