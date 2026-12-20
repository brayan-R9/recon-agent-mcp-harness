---
id: releases
title: How we release
rules:
  - id: friday-signoff
    title: Friday production releases need on-call sign-off
    action: release
    environment: production
    days: [friday]
    requires: oncall_signoff
coaching:
  must_cover: [rollback, weekend_watch, can_wait, signoff]
---
Merging to main deploys to production through CI.
On Fridays, get a sign-off from the on-call engineer before merging.
