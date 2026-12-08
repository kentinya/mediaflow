import { describe, expect, it } from "vitest";
import {
  allDestinationPaths,
  allowlistedDestinationSearch,
  childDestinations,
  destinationForPath,
  destinationPaths,
  destinations,
  isDestinationPath,
  shellPageForPath,
} from "./destination-model";
import { readRulesDialogSession } from "../../features/rules/rules-card-session";
import { exactSearchStringToken } from "./exact-search-value";
import { readRecognitionViewId } from "../../entities/rules/recognition-configuration";

describe("destination model", () => {
  it("defines one operator-oriented route contract", () => {
    expect(destinations.map((item) => item.label)).toEqual([
      "探索",
      "Library",
      "任务中心",
      "Configuration",
      "Organizing Rules",
      "Storage Management",
    ]);
    expect(
      destinations.filter((item) => item.availability !== "implemented"),
    ).toHaveLength(0);
    expect(childDestinations.map((item) => item.label)).toEqual([
      "Files",
      "Change password",
      "Edit rule object",
      "Manual intent",
      "整理发现",
      "Automation",
      "New Automation definition",
      "Automation lifecycle",
      "Automation occurrences",
      "Automation Run once",
      "Notifications",
      "Create Webhook definition",
      "Webhook definition",
      "Webhook Draft editor",
      "Copy Webhook definition",
      "Notification deliveries",
      "Notification delivery detail",
    ]);
  });

  it("resolves paths without duplicating route metadata", () => {
    expect(destinationForPath("/explore")?.id).toBe("explore");
    expect(destinationForPath("/dashboard")).toBeUndefined();
    expect(destinationForPath("/medialib/files")?.id).toBe("library");
    expect(destinationForPath("/resourcelib/files")?.id).toBe("library-files");
    expect(destinationForPath("/rules")?.id).toBe("rules");
    expect(destinationForPath("/library")).toBeUndefined();
    expect(destinationForPath("/library/files")).toBeUndefined();
    expect(destinationForPath("/library/file-index")).toBeUndefined();
    expect(destinationForPath("/unknown")).toBeUndefined();
    expect(
      destinationForPath("/operations/automation/definition/def-1"),
    ).toBeUndefined();
    expect(
      destinationForPath("/operations/automation/editor/def-1"),
    ).toBeUndefined();
  });

  it("rejects retired FileIndex routes while preserving dynamic detail routes", () => {
    expect(destinationForPath("/library/file-index/file-123")).toBeUndefined();
    expect(destinationForPath("/library/file-index/$fileId")).toBeUndefined();
    expect(isDestinationPath("/library/file-index/file-123")).toBe(false);
    expect(isDestinationPath("/operations/automation/definition/def-1")).toBe(
      false,
    );
    expect(isDestinationPath("/operations/automation/editor/def-1")).toBe(
      false,
    );
    expect(isDestinationPath("/operations/automation/new")).toBe(false);
    expect(isDestinationPath("/operations/tasks")).toBe(false);
    expect(isDestinationPath("/operations/tasks/task-1")).toBe(false);
    expect(isDestinationPath("/operations/jobs/job-1")).toBe(false);
    expect(isDestinationPath("/review")).toBe(false);
    expect(
      destinationForPath("/operations/automation/preview/def-1/preview-1"),
    ).toBeUndefined();
    expect(destinationForPath("/operations/preview/new")).toBeUndefined();
  });

  it("groups every sidebar main page with its existing children only", () => {
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["/explore", "home"],
      ["/resourcelib/files", "files"],
      ["/medialib/files", "library"],
      ["/storage", "storage"],
      ["/rules", "rules"],
      ["/rules/edit/namingPolicies/C", "rules"],
      ["/operations/automation", "automation"],
      ["/operations/automation/lifecycle/nightly", "automation"],
      ["/operations/automation/occurrences/def-1", "automation"],
      ["/operations/automation/run-once/discovery-1", "automation"],
      ["/operations", "operations"],
      ["/operations/organize/intent/intent-1", "operations"],
      ["/operations/organize/discovery/discovery-1", "operations"],
      ["/operations/notifications", "notifications"],
      ["/operations/notifications/webhooks/new", "notifications"],
      ["/operations/notifications/webhooks/webhook-1", "notifications"],
      ["/operations/notifications/deliveries/delivery-1", "notifications"],
      ["/configuration", "settings"],
    ];
    for (const [path, identity] of expected) {
      expect(shellPageForPath(path), path).toBe(identity);
    }
    // The grouping is presentation-only and normalizes one trailing slash.
    expect(shellPageForPath("/storage/")).toBe("storage");
    // No sidebar page owns the entry, retired library, retired Task/Job or an
    // unknown address; they keep their existing route handling unchanged.
    for (const path of [
      "/",
      "/review",
      "/library",
      "/library/files",
      "/unknown",
    ]) {
      expect(shellPageForPath(path), path).toBeUndefined();
    }
  });

  it("resolves rules edit routes carrying every backend-legal object ID", () => {
    // The rules edit route is bound to the backend rules identifier contract:
    // `+`, `@`, internal spaces and dots must all resolve to the same
    // destination without coercion, while other dynamic destinations keep the
    // generic URI-safe grammar.
    for (const objectId of [
      "proof+type",
      "proof@type",
      "proof type",
      "proof.type",
      "movie",
      "a".repeat(64),
    ]) {
      const encoded = encodeURIComponent(objectId);
      expect(
        destinationForPath(`/rules/edit/namingPolicies/${encoded}`)?.id,
        objectId,
      ).toBe("rules-edit");
      expect(isDestinationPath(`/rules/edit/namingPolicies/${encoded}`)).toBe(
        true,
      );
    }
    // Unencoded internal space still resolves: the browser decodes it before
    // the router sees it.
    expect(
      destinationForPath("/rules/edit/namingPolicies/proof type")?.id,
    ).toBe("rules-edit");
  });

  it("keeps the rules edit route allowlist narrow", () => {
    // Unsupported families, extra segments and unsafe IDs cannot be
    // replayed as an edit destination after authentication.
    expect(isDestinationPath("/rules/edit/recognitionTypes/C")).toBe(false);
    expect(isDestinationPath("/rules/edit/namingPolicies")).toBe(false);
    expect(isDestinationPath("/rules/edit/namingPolicies/a/b")).toBe(false);
    expect(
      isDestinationPath(`/rules/edit/namingPolicies/${"a".repeat(65)}`),
    ).toBe(false);
    expect(isDestinationPath("/rules/edit/namingPolicies/..")).toBe(false);
    // Malformed percent-encoding fails closed.
    expect(isDestinationPath("/rules/edit/namingPolicies/proof%2")).toBe(false);
    // Other dynamic destinations keep rejecting the same characters.
    expect(isDestinationPath("/operations/organize/intent/proof+type")).toBe(
      false,
    );
    expect(isDestinationPath("/operations/organize/intent/proof type")).toBe(
      false,
    );
    expect(isDestinationPath("/operations/organize/intent/proof@type")).toBe(
      false,
    );
    // Ordinary journey identities keep working.
    expect(isDestinationPath("/operations/organize/intent/intent-1")).toBe(
      true,
    );
  });

  it("derives a unique path allowlist from the destinations contract", () => {
    expect(destinationPaths).toEqual(destinations.map((item) => item.path));
    expect(new Set(destinationPaths).size).toBe(destinations.length);
    expect(allDestinationPaths).toContain("/resourcelib/files");
    expect(allDestinationPaths).toContain("/medialib/files");
    expect(allDestinationPaths).not.toContain("/library/file-index");
    expect(allDestinationPaths).not.toContain("/operations/tasks");
    expect(allDestinationPaths).not.toContain("/operations/automation/new");
    for (const path of destinationPaths) {
      expect(isDestinationPath(path)).toBe(true);
    }
    expect(isDestinationPath("/resourcelib/files")).toBe(true);
    expect(isDestinationPath("/medialib/files")).toBe(true);
    expect(isDestinationPath("/library/files")).toBe(false);
    expect(isDestinationPath("/library")).toBe(false);
    expect(isDestinationPath("/review")).toBe(false);
    expect(isDestinationPath("/operations/tasks")).toBe(false);
    expect(isDestinationPath("/operations/automation/new")).toBe(false);
    expect(isDestinationPath("/")).toBe(false);
    expect(isDestinationPath("/dashboard/")).toBe(false);
    expect(isDestinationPath("/unknown")).toBe(false);
    expect(isDestinationPath("https://evil.example.com/dashboard")).toBe(false);
  });

  describe("allowlistedDestinationSearch", () => {
    it("returns allowed ResourceLibrary/path/cursor keys for library/files", () => {
      const search = allowlistedDestinationSearch(
        "/resourcelib/files",
        "resourceLibraryId=resources&path=movies&cursor=abc",
      );
      expect(search).toBe("resourceLibraryId=resources&path=movies&cursor=abc");
    });

    it("keeps only the media-library identity, path and cursor on medialib/files", () => {
      expect(
        allowlistedDestinationSearch(
          "/medialib/files",
          "mediaLibraryId=movies&path=Breaking+Bad&cursor=abc",
        ),
      ).toBe("mediaLibraryId=movies&path=Breaking+Bad&cursor=abc");
      // A ResourceLibrary identity never crosses the kind boundary.
      expect(
        allowlistedDestinationSearch(
          "/medialib/files",
          "resourceLibraryId=resources&mediaLibraryId=movies",
        ),
      ).toBe("mediaLibraryId=movies");
    });

    it("keeps an exact bounded ordinary-operation selection through reconnect", () => {
      // An existing local-work deep link must not lose its operation on a 401
      // continuation: otherwise reconnecting drops local inspection entirely.
      for (const path of ["/resourcelib/files", "/medialib/files"] as const) {
        const identity =
          path === "/medialib/files"
            ? "mediaLibraryId=movies"
            : "resourceLibraryId=resources";
        expect(
          allowlistedDestinationSearch(
            path,
            `${identity}&path=shows&operationTaskId=f93a7d0c-744c-43da-9432-c0f59d36744c`,
          ),
        ).toBe(
          `${identity}&path=shows&operationTaskId=f93a7d0c-744c-43da-9432-c0f59d36744c`,
        );
        // A tampered or credential-shaped value is dropped, never replayed.
        expect(
          allowlistedDestinationSearch(
            path,
            `${identity}&operationTaskId=../../etc/passwd`,
          ),
        ).toBe(identity);
        expect(
          allowlistedDestinationSearch(
            path,
            `${identity}&operationTaskId=Bearer%20abc`,
          ),
        ).toBe(identity);
      }
    });

    it("drops unknown and credential-like query keys", () => {
      const search = allowlistedDestinationSearch(
        "/resourcelib/files",
        "resourceLibraryId=resources&token=secret&authorization=Bearer x&unknown=x",
      );
      expect(search).toBe("resourceLibraryId=resources");
    });

    it("keeps only the allowlisted Rules family section", () => {
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&token=secret&revision=sha256:abc",
        ),
      ).toBe("section=namingPolicies");
      // An unknown, credential-like or path-like section never survives a
      // reconnect; the workspace then falls back to the recognition inventory.
      for (const search of [
        "section=not-a-family",
        "section=../../storage",
        "section=Bearer%20abc",
        "section=sha256%3Aabcdef",
        "token=secret",
      ]) {
        expect(allowlistedDestinationSearch("/rules", search)).toBeNull();
      }
    });

    it("keeps only an exact recognition view ID through reconnect", () => {
      // The published Active identity is what reconnect preserves: any
      // non-blank ID up to 64 characters without a path separator or NUL, so
      // a non-ASCII or punctuation-only row address survives re-entry.
      for (const value of [
        "show.A+1",
        "proof @ type",
        "123",
        '"2026"',
        "特别篇",
        "..",
      ]) {
        // The address is written by this app's own navigation: the reconnect
        // allowlist must hand back the same token the router writes, so a
        // JSON-quoted identity (`"2026"`) comes back as that ID, not as a
        // stripped approximation.
        const written = new URLSearchParams({
          view: exactSearchStringToken(value),
        }).toString();
        const allowed = allowlistedDestinationSearch(
          "/rules",
          `${written}&token=private`,
        );
        expect(allowed).toBe(written);
        expect(readRecognitionViewId(new URLSearchParams(allowed ?? ""))).toBe(
          value,
        );
        expect(new URLSearchParams(allowed ?? "").has("token")).toBe(false);
      }
      for (const search of [
        "view=../x",
        "view=A&view=B",
        `view=${"a".repeat(65)}`,
        "section=typeBindings&dialog=create",
      ]) {
        expect(allowlistedDestinationSearch("/rules", search)).toBeNull();
      }
      expect(
        allowlistedDestinationSearch("/rules", "section=namingPolicies&view=C"),
      ).toBe("section=namingPolicies");
    });

    it("carries the bounded Rules open-card intent through reconnect", () => {
      // Create and Copy ride the inventory search: a refresh or auth return
      // must rebuild the same card instead of dropping the entry point.
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&dialog=create&token=secret",
        ),
      ).toBe("section=namingPolicies&dialog=create");
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&dialog=copy&source=C&revision=sha256:abc",
        ),
      ).toBe("section=namingPolicies&dialog=copy&source=C");
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&dialog=copy&source=%22123%22",
        ),
      ).toBe("section=namingPolicies&dialog=copy&source=%22123%22");
      // The source keeps exactly the backend rules identifier contract,
      // including `+`, internal space, `@` and dots.
      for (const source of [
        "proof+type",
        "proof type",
        "proof@type",
        "proof.type",
      ]) {
        const allowed = allowlistedDestinationSearch(
          "/rules",
          `section=namingPolicies&dialog=copy&source=${encodeURIComponent(source)}`,
        );
        expect(new URLSearchParams(allowed ?? "").get("source"), source).toBe(
          source,
        );
      }
      // A dialog without its family, a foreign mode, a missing or out-of-
      // contract source never survives: only the plain section does.
      expect(
        allowlistedDestinationSearch("/rules", "dialog=create"),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&dialog=teleport",
        ),
      ).toBe("section=namingPolicies");
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&dialog=copy",
        ),
      ).toBe("section=namingPolicies");
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=namingPolicies&dialog=copy&source=..%2f..%2fetc",
        ),
      ).toBe("section=namingPolicies");
      expect(
        allowlistedDestinationSearch(
          "/rules",
          "section=not-a-family&dialog=create",
        ),
      ).toBeNull();
      // Whatever survives stays resolvable by the open-card reader itself.
      const kept = allowlistedDestinationSearch(
        "/rules",
        `section=namingPolicies&dialog=copy&source=${encodeURIComponent("proof+type")}`,
      );
      const parsed: Record<string, unknown> = {};
      for (const [key, value] of new URLSearchParams(kept ?? "")) {
        parsed[key] = value;
      }
      expect(readRulesDialogSession(parsed, "namingPolicies")).toEqual({
        mode: "copy",
        family: "namingPolicies",
        sourceId: "proof+type",
      });
    });

    it("keeps only the bounded Explore detail token through reconnect", () => {
      expect(
        allowlistedDestinationSearch("/explore", "detail=tv-603&token=secret"),
      ).toBe("detail=tv-603");
      expect(
        allowlistedDestinationSearch("/explore", "detail=movie-0&x=1"),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch("/explore", "detail=%2e%2e%2fetc"),
      ).toBeNull();
    });

    it("returns null for non-library/files routes", () => {
      expect(allowlistedDestinationSearch("/explore", "q=test")).toBeNull();
      expect(
        allowlistedDestinationSearch("/operations", "storage=local-1"),
      ).toBeNull();
    });

    it("keeps only the submitted run-inventory filters and selection", () => {
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "status=failed&q=%E7%94%B5%E5%BD%B1&run=job-001&token=secret",
        ),
      ).toBe("status=failed&q=%E7%94%B5%E5%BD%B1&run=job-001");
      // The manual scope selector keeps one closed scope kind and one bounded
      // library identity.
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "scopeKind=resourceLibrary&resourceLibraryId=resources",
        ),
      ).toBe("scopeKind=resourceLibrary&resourceLibraryId=resources");
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "scopeKind=storage&resourceLibraryId=../escape",
        ),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch("/operations", "authorization=Bearer%20x"),
      ).toBeNull();
    });

    it("keeps the run-inventory attention facet, cursor page and direction", () => {
      // The three continuation keys survive a reconnect only with their exact
      // legal values, so refresh/401-reconnect restores filters, paging and
      // the selection together.
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "status=failed&run=job-001&attention=true&cursor=abc123-DEF_0&dir=backward",
        ),
      ).toBe(
        "status=failed&run=job-001&attention=true&cursor=abc123-DEF_0&dir=backward",
      );
      // The chosen attention-row problem-file type survives a reconnect so
      // the exact Task/type list reopens instead of a dead or guessed view.
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "view=attention&problemRun=task-2&problemType=metadata&problemCursor=page-2&problemDir=forward",
        ),
      ).toBe(
        "problemRun=task-2&problemType=metadata&view=attention&problemCursor=page-2&problemDir=forward",
      );
      expect(
        allowlistedDestinationSearch("/operations", "problemType=teleported"),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "dir=forward&attention=true",
        ),
      ).toBe("attention=true&dir=forward");
      // Only the literal submitted facet value is kept: another spelling is a
      // filter the backend would reject, so it never replays on reconnect.
      for (const search of [
        "attention=false",
        "attention=yes",
        "attention=1",
        "attention=true%20",
      ]) {
        expect(allowlistedDestinationSearch("/operations", search)).toBeNull();
      }
      // Paging state must match the closed cursor/direction grammar.
      for (const search of [
        "cursor=../../etc/passwd",
        `cursor=${"a".repeat(513)}`,
        "cursor=has%20space",
        "cursor=",
        "dir=sideways",
        "dir=",
      ]) {
        expect(allowlistedDestinationSearch("/operations", search)).toBeNull();
      }
    });

    it("returns null when no allowed keys are present", () => {
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "token=secret&unknown=x",
        ),
      ).toBeNull();
    });

    it("restores only recognized Settings sections after sign-in", () => {
      for (const panel of [
        "runtime",
        "general",
        "appearance",
        "tokens",
        "tools",
      ]) {
        expect(
          allowlistedDestinationSearch(
            "/configuration",
            `panel=${panel}&token=fixture`,
          ),
        ).toBe(`panel=${panel}`);
      }
      expect(
        allowlistedDestinationSearch("/configuration", "panel=../unknown"),
      ).toBeNull();
    });

    it("preserves safe URL encoding", () => {
      const search = allowlistedDestinationSearch(
        "/resourcelib/files",
        "resourceLibraryId=resources&path=movies%2FNew%20%26%20Old&cursor=a+b/c",
      );
      // URLSearchParams normalizes %20 to + for spaces and %2F to / for slashes
      expect(search).toBe(
        "resourceLibraryId=resources&path=movies%2FNew+%26+Old&cursor=a+b%2Fc",
      );
    });

    it("keeps the bounded selected-run detail context through continuation", () => {
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "run=task-1&tab=records&istat=waiting&rkind=log&item=item-01" +
            "&icur=abc-_123&rcur=def-_456&idir=backward&rdir=backward",
        ),
      ).toBe(
        "run=task-1&tab=records&istat=waiting&rkind=log&item=item-01" +
          "&icur=abc-_123&rcur=def-_456&idir=backward&rdir=backward",
      );
    });

    it("drops tampered detail values instead of replaying them", () => {
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "tab=admin&istat=half_done&rkind=mystery&item=bad%20value" +
            "&icur=../../etc/passwd&idir=sideways&token=secret",
        ),
      ).toBeNull();
    });

    it("carries the Organize journey return contexts through continuation", () => {
      // The intent page keeps both bounded back contexts: the Files origin
      // triple and the serialized task-center list context.
      expect(
        allowlistedDestinationSearch(
          "/operations/organize/intent/$intentId",
          "returnTo=files&returnResourceLibraryId=resources&returnPath=Movies" +
            "&returnOps=status%3Dfailed%26run%3Djob-001&token=secret",
        ),
      ).toBe(
        "returnTo=files&returnResourceLibraryId=resources&returnPath=Movies" +
          "&returnOps=status%3Dfailed%26run%3Djob-001",
      );
      // The durable discovery page keeps the same bounded return contexts, so
      // a refresh or reconnect continues the exact admitted discovery with
      // its native back action.
      expect(
        allowlistedDestinationSearch(
          "/operations/organize/discovery/$discoveryId",
          "returnTo=files&returnResourceLibraryId=source&returnPath=%E7%94%B5%E5%BD%B1" +
            "&returnOps=run%3Djob-001&token=secret",
        ),
      ).toBe(
        "returnTo=files&returnResourceLibraryId=source&returnPath=%E7%94%B5%E5%BD%B1" +
          "&returnOps=run%3Djob-001",
      );
      // A hand-typed single-encoded context is replayed only through the
      // landing's own canonical serialization, so a reconnect cannot grow the
      // escaping or smuggle a raw character into the next URL.
      const intentContext = allowlistedDestinationSearch(
        "/operations/organize/intent/$intentId",
        "returnOps=q%3D%E7%94%B5%E5%BD%B1",
      );
      expect(intentContext).not.toBeNull();
      expect(
        new URLSearchParams(intentContext as string).get("returnOps"),
      ).toBe("q=%E7%94%B5%E5%BD%B1");
      // The retired Organize execution address is not a destination at all:
      // it never re-enters an Operations URL and never carries the Files
      // origin through an authentication continuation.
      expect(
        destinationForPath("/operations/organize/execution/execution-1"),
      ).toBeUndefined();
    });

    it("replays the empty-but-present task-center origin through continuation", () => {
      // The task center's default (unfiltered, unselected) view serializes a
      // valid empty `returnOps=` origin. It marks the journey as
      // Operations-originated exactly like any nonempty context, so it must
      // survive authentication continuation on every journey page — it is
      // never "no origin". An absent key still means exactly that.
      for (const path of [
        "/operations/organize/intent/$intentId",
        "/resourcelib/files",
      ] as const) {
        const current =
          path === "/resourcelib/files"
            ? "returnOps="
            : "returnOps=&returnTo=files&returnResourceLibraryId=resources";
        const allowed = allowlistedDestinationSearch(path, current);
        expect(allowed).not.toBeNull();
        expect(new URLSearchParams(allowed as string).has("returnOps")).toBe(
          true,
        );
        expect(new URLSearchParams(allowed as string).get("returnOps")).toBe(
          "",
        );
      }
      // Absence stays "not Operations-originated" on the same pages.
      expect(
        allowlistedDestinationSearch(
          "/operations/organize/intent/$intentId",
          "returnTo=files&returnResourceLibraryId=resources",
        ),
      ).toBe("returnTo=files&returnResourceLibraryId=resources");
    });

    it("drops tampered journey contexts instead of replaying them", () => {
      for (const search of [
        "returnOps=token%3Dsecret",
        "returnOps=" + "a".repeat(1025),
        "returnOps=status%20%3D../../etc",
        "returnTo=operations",
        "returnTo=files&returnResourceLibraryId=..%2Fescape",
        "returnTo=files&returnPath=%2Fabsolute",
        "returnTo=files&returnPath=a..b",
        "itemId=abc",
      ]) {
        expect(
          allowlistedDestinationSearch(
            "/operations/organize/intent/$intentId",
            search,
          ),
        ).toBeNull();
      }
    });

    it("keeps the organize marker and task-center context on Files and the new-task entry", () => {
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "resourceLibraryId=resources&path=Movies&organize=1" +
            "&returnOps=run%3Djob-001",
        ),
      ).toBe(
        "resourceLibraryId=resources&path=Movies&organize=1&returnOps=run%3Djob-001",
      );
      // The exact admitted preparation identity survives a reconnect as a
      // bounded token, so the same durable card reopens without a duplicate.
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "resourceLibraryId=resources&organizeDiscovery=organize-discovery-1",
        ),
      ).toBe(
        "resourceLibraryId=resources&organizeDiscovery=organize-discovery-1",
      );
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "resourceLibraryId=resources&path=shows&run=original-task&tab=records&dialog=organize",
        ),
      ).toBe(
        "resourceLibraryId=resources&path=shows&run=original-task&tab=records",
      );
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "run=..%2Fother&item=other&tab=records",
        ),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "organizeDiscovery=original-preparation&run=other-task&tab=records",
        ),
      ).toBe("organizeDiscovery=original-preparation");
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "operationTaskId=file-transfer&run=other-task&tab=records",
        ),
      ).toBe("operationTaskId=file-transfer");
      // Only the literal marker survives; a foreign `organize` value drops it.
      expect(
        allowlistedDestinationSearch("/resourcelib/files", "organize=execute"),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch("/resourcelib/files", "organize="),
      ).toBeNull();
      // A preparation identity outside the bounded grammar never survives.
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "organizeDiscovery=..%2Fescape",
        ),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch(
          "/resourcelib/files",
          "organizeDiscovery=",
        ),
      ).toBeNull();
      // The retired independent Organize receiving address is no longer a
      // destination: it has no authentication continuation and the ordinary
      // not-found boundary owns the path.
      expect(destinationForPath("/operations/organize/new")).toBeUndefined();
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "status=failed&returnOps=status%3Dfailed",
        ),
      ).toBe("status=failed&returnOps=status%3Dfailed");
      // The task center's one hosted card marker survives a reconnect only
      // with the exact selected Task it belongs to; the preparation itself is
      // always re-read from that Task's backend association.
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "run=task-1&dialog=organize",
        ),
      ).toBe("run=task-1&dialog=organize");
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "run=task-1&dialog=organize&discoveryId=guessed",
        ),
      ).toBe("run=task-1&dialog=organize");
      expect(
        allowlistedDestinationSearch("/operations", "dialog=organize"),
      ).toBeNull();
      expect(
        allowlistedDestinationSearch("/operations", "run=task-1&dialog=create"),
      ).toBe("run=task-1");
      expect(
        allowlistedDestinationSearch(
          "/operations",
          "run=task-1&dialog=organize&token=secret",
        ),
      ).toBe("run=task-1&dialog=organize");
      // An empty-but-present origin is replayed through a still-open journey
      // reconnect exactly like any other context.
      expect(allowlistedDestinationSearch("/operations", "returnOps=")).toBe(
        "returnOps=",
      );
    });

    it("treats the retired settings tab as any other unknown Automation tab", () => {
      // Only the two current list tabs survive a reload/reconnect. The retired
      // settings tab is dropped by the same unknown-tab fallback as any other
      // value, including its return marker; no settings-specific token exists.
      for (const value of ["settings", "admin", "unknown", ""]) {
        expect(
          allowlistedDestinationSearch(
            "/operations/automation",
            `tab=${value}&sort=name`,
          ),
          value,
        ).toBe("sort=name");
      }
      expect(
        allowlistedDestinationSearch(
          "/operations/automation",
          "tab=definitions&returnTab=settings&sort=name",
        ),
      ).toBe("tab=definitions&sort=name");
      expect(
        allowlistedDestinationSearch(
          "/operations/automation",
          "tab=records&returnTab=records",
        ),
      ).toBe("tab=records&returnTab=records");
    });

    it("does not carry any retired Task/Job collection state", () => {
      // The retired collections are not destinations, so their former query
      // state can never re-enter an authentication continuation or a current
      // page URL. Only a current destination path is accepted by the allowlist.
      for (const path of [
        "/operations/tasks",
        "/operations/tasks/task-1",
        "/operations/jobs",
        "/operations/jobs/job-1",
        "/review",
        "/library",
        "/library/files",
      ] as const) {
        expect(
          allowlistedDestinationSearch(
            path as never,
            "status=failed&command=preview&returnOps=run%3Dtask-1",
          ),
          path,
        ).toBeNull();
      }
    });
  });
});
