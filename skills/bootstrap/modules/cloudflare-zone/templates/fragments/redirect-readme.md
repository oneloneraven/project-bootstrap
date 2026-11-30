The redirect ruleset starts with the rule that sends `www.{{zone_name}}` to the
apex, keeping the path and query; the app that serves the apex declares the
`www` record, and no ruleset of its own.