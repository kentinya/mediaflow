import { RULE_FAMILY_LABELS } from "../../entities/rules/rules-workspace";
import { ClassificationPolicyFields } from "./ClassificationPolicyFields";
import { MetadataPolicyFields } from "./MetadataPolicyFields";
import { NamingPolicyFields } from "./NamingPolicyFields";
import { OrganizePolicyFields } from "./OrganizePolicyFields";
import type { PolicyFormProps } from "./rules-policy-form-fields";

interface Props extends PolicyFormProps {
  readonly onSubdialogChange?: (open: boolean) => void;
  readonly onDraftRuleAdded: (name: string) => void;
}

export function RulesObjectForm({
  onSubdialogChange = () => {},
  onDraftRuleAdded,
  ...props
}: Props) {
  const { family } = props;
  return (
    <div
      className="mf-rules-form"
      data-family={family}
      aria-label={`${RULE_FAMILY_LABELS[family]}表单`}
    >
      {family === "metadataPolicies" && <MetadataPolicyFields {...props} />}
      {family === "namingPolicies" && <NamingPolicyFields {...props} />}
      {family === "classificationPolicies" && (
        <ClassificationPolicyFields
          {...props}
          onSubdialogChange={onSubdialogChange}
          onDraftRuleAdded={onDraftRuleAdded}
        />
      )}
      {family === "organizePolicies" && <OrganizePolicyFields {...props} />}
    </div>
  );
}
