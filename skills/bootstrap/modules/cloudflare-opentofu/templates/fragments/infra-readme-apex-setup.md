 The apex and `www.{{zone_name}}` have no records of their own yet, and that
   stack's redirect ruleset has the `www` redirect rule: apply it first, so
   the redirect answers when this stack's `www` record appears.