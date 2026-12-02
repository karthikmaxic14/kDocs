package com.karthikdocs.workspace;

/** Workspace roles, lowest first: a role includes everything below it. */
public enum WorkspaceRole {
  VIEWER,
  EDITOR,
  WORKSPACE_ADMIN;

  public boolean atLeast(WorkspaceRole other) {
    return compareTo(other) >= 0;
  }
}
