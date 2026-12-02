package com.karthikdocs.organization;

/** Organization roles, lowest first: a role includes everything below it. */
public enum OrgRole {
  ORG_MEMBER,
  ORG_ADMIN,
  OWNER;

  public boolean atLeast(OrgRole other) {
    return compareTo(other) >= 0;
  }
}
