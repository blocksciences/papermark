require("tsx/cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveItemPermissions } = require("../permission-resolution.ts");
const folders = [
  { id: "root", parentId: null },
  { id: "child", parentId: "root" },
];
const documents = [
  { id: "doc", folderId: "child" },
  { id: "root-doc", folderId: null },
];
const row = (
  itemId,
  canView,
  canDownload = false,
  itemType = "DATAROOM_FOLDER",
) => ({ itemId, itemType, canView, canDownload });
test("inheritance follows root view-only defaults through nested folders", () => {
  const result = resolveItemPermissions(
    folders,
    documents,
    [],
    "INHERIT_FROM_PARENT",
    "VIEW_ONLY",
  );
  assert.deepEqual(result.documents.get("doc"), {
    canView: true,
    canDownload: false,
  });
});
test("hidden and explicit-permission strategies hide absent rows", () => {
  for (const strategy of ["HIDDEN_BY_DEFAULT", "ASK_EVERY_TIME"]) {
    const result = resolveItemPermissions(
      folders,
      documents,
      [],
      strategy,
      "VIEW_AND_DOWNLOAD",
    );
    assert.deepEqual(result.documents.get("root-doc"), {
      canView: false,
      canDownload: false,
    });
  }
});
test("a denied folder hides a descendant with an explicit grant", () => {
  const result = resolveItemPermissions(
    folders,
    documents,
    [
      row("root", false),
      row("child", true, true),
      row("doc", true, true, "DATAROOM_DOCUMENT"),
    ],
    "INHERIT_FROM_PARENT",
    "VIEW_AND_DOWNLOAD",
  );
  assert.deepEqual(result.documents.get("doc"), {
    canView: false,
    canDownload: false,
  });
});
test("a child may explicitly grant download inside a visible view-only folder", () => {
  const result = resolveItemPermissions(
    folders,
    documents,
    [row("doc", true, true, "DATAROOM_DOCUMENT")],
    "INHERIT_FROM_PARENT",
    "VIEW_ONLY",
  );
  assert.deepEqual(result.documents.get("doc"), {
    canView: true,
    canDownload: true,
  });
});
test("hidden root defaults can be overridden by a root grant", () => {
  const result = resolveItemPermissions(
    folders,
    documents,
    [row("root", true)],
    "INHERIT_FROM_PARENT",
    "HIDDEN",
  );
  assert.equal(result.documents.get("doc").canView, true);
  assert.equal(result.documents.get("root-doc").canView, false);
});
test("mismatched item types do not grant access", () => {
  const result = resolveItemPermissions(
    folders,
    documents,
    [row("doc", true, true)],
    "HIDDEN_BY_DEFAULT",
    "HIDDEN",
  );
  assert.equal(result.documents.get("doc").canView, false);
});
test("cycles and orphaned parents fail closed", () => {
  const result = resolveItemPermissions(
    [
      { id: "a", parentId: "b" },
      { id: "b", parentId: "a" },
    ],
    [
      { id: "doc", folderId: "a" },
      { id: "orphan", folderId: "missing" },
    ],
    [],
    "INHERIT_FROM_PARENT",
    "VIEW_AND_DOWNLOAD",
  );
  assert.equal(result.documents.get("doc").canView, false);
  assert.equal(result.documents.get("orphan").canView, false);
});
