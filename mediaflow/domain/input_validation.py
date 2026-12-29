"""Reviewed messages that may cross the API boundary for rejected input."""

from enum import StrEnum


class InputIssue(StrEnum):
    CONTENT_LENGTH = "invalid Content-Length"
    INVALID_JSON = "request body must be valid UTF-8 JSON"
    JSON_OBJECT = "request JSON must be an object"
    RETIRED_REMOTE_EXECUTION = (
        "api.remoteExecution is retired with the remote execution ticket and cannot be "
        "published; remove it from the submitted configuration"
    )
    RETIRED_TOKEN_ENV = (
        "api.tokenEnv is retired; remove it from the submitted configuration. "
        "Web accounts and server-side sessions authenticate every current entry"
    )
    RETIRED_PRINCIPALS = (
        "api.principals is retired; remove it from the submitted configuration. "
        "Create the first administrator through the Web sign-in page with a "
        "one-time code from `python -m mediaflow.host_operations issue-setup-code`"
    )
    FORBIDDEN_PRINCIPAL_SECRET = (
        "literal credentials are forbidden in api.principals; "
        "remove the retired api.principals section"
    )
    FORBIDDEN_CONFIGURATION_SECRET = (
        "literal secret fields are forbidden in configuration; use supported environment references"
    )
    RETIRED_STORAGE_FIELDS = (
        "top-level Storage connection fields are retired; move them to Storage.options"
    )
    RETIRED_SYSTEM_PATHS = (
        "cachePath, logPath and exportPath are not supported; remove them from the configuration"
    )
    CLASSIFICATION_RULES_ARRAY = "classificationPolicies rules must be an array"
    CLASSIFICATION_RULE_OBJECT = "each classificationPolicies rule must be an object"
    CLASSIFICATION_RULE_RESULT = (
        "each classificationPolicies rule result requires path and may include groupByCatalogPrefix"
    )
    DISABLED_STORAGE_REFERENCE = (
        "an enabled library references disabled Storage; enable the Storage or disable or rebind "
        "the library"
    )
    UNSUPPORTED_OBJECT_FIELD = (
        "the configuration object contains an unsupported field; use only fields for its type"
    )
    LOCAL_ROOT_PATH = (
        "Local Storage rootPath must be a host-absolute path without NUL or parent traversal ('..')"
    )
    AUTOMATION_MODE = "unsupported Automation Task Definition mode; expected automatic-organization"
    AUTOMATION_MODE_REQUIRED = (
        "Automation Task Definition mode is required; use automatic-organization"
    )
    AUTOMATION_SCOPE = "Automation Task Definition sourceScope must be a safe Storage-relative path"
    AUTOMATION_UNKNOWN_LIBRARY = (
        "Automation Task Definition references unknown ResourceLibrary; select an enabled library"
    )
    AUTOMATION_DISABLED_LIBRARY = "Automation Task Definition ResourceLibrary must be enabled"
    PREVIEW_SAMPLE_OBJECT = "bound policy preview sample must be an object"
    PREVIEW_TYPED_SAMPLE = (
        "bound policy preview requires a typed sample so RecognitionType is explicit"
    )
    PREVIEW_SAMPLE_BINDING = (
        "bound policy preview sample RecognitionType must match the selected binding"
    )
    ORGANIZE_OPERATION = "OrganizePolicy operation must be Move, Copy, HardLink, or SoftLink"
    ORGANIZE_UNSUPPORTED_OPERATION = (
        "unsupported OrganizePolicy operation; choose Move, Copy, HardLink, or SoftLink"
    )
    ORGANIZE_CONFLICT_STRATEGY = (
        "organize policy conflictStrategy must be skip, rename, manual, or overwrite"
    )
    ORGANIZE_ATTACHMENTS = "organize policy attachments must be an object"
    ORGANIZE_ATTACHMENT_FIELD = "unknown attachment policy field"
    ORGANIZE_ATTACHMENT_BOOLEAN = "attachment policy fields must be boolean"
    ORGANIZE_HASH_OBJECT = "organize policy duplicateDetection must be an object"
    ORGANIZE_HASH_FIELD = "unknown duplicateDetection field"
    ORGANIZE_HASH_MODE = "duplicateDetection mode must be none, fast, or full"
    ORGANIZE_ROLLBACK_OBJECT = "organize policy rollback must be an object"
    ORGANIZE_ROLLBACK_FIELD = "unknown rollback policy field"
    ORGANIZE_CLEANUP_OBJECT = "sourceDirectoryCleanup must be an object"
    ORGANIZE_CLEANUP_FIELD = "unknown sourceDirectoryCleanup field"
    ORGANIZE_CLEANUP_MODE = "sourceDirectoryCleanup mode must be none, empty, or ignorable"
    ORGANIZE_CLEANUP_PATTERNS = "sourceDirectoryCleanup ignorePatterns must be an array of strings"
    HASH_INTEGER_LIMITS = "Hash policy limits must be integers"
    HASH_FAST_SAMPLE = "fast Hash sample must be between 1 byte and 64 MiB"
    HASH_CHUNK_SIZE = "Hash chunk size must be between 1 byte and 16 MiB"
    HASH_FULL_SIZE = "full Hash maximum file size must be between 1 byte and 16 TiB"
    CLEANUP_PARENTS = "cleanup maximum parent directories must be between 1 and 10"
    CLEANUP_ENTRIES = "cleanup maximum entries must be between 1 and 1000"
    CLEANUP_PATTERN_LIMIT = "cleanup supports at most 32 ignore patterns"
    CLEANUP_UNSAFE_PATTERN = "cleanup ignore pattern is unsafe"
    CLEANUP_IGNORABLE_MODE = "cleanup ignore patterns require ignorable mode"
    CLEANUP_REQUIRED_PATTERNS = "ignorable cleanup requires explicit ignore patterns"


class InputValidationError(ValueError):
    """A known input failure with a public reason separate from its diagnostic."""

    def __init__(self, issue: InputIssue, diagnostic: str | None = None) -> None:
        super().__init__(diagnostic if diagnostic is not None else issue.value)
        self.issue = issue


def public_input_message(error: Exception) -> str | None:
    if isinstance(error, InputValidationError) and isinstance(error.issue, InputIssue):
        return error.issue.value
    return None
