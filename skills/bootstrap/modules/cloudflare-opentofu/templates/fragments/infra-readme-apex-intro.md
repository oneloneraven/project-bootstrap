 The app serves the zone's apex, so this stack declares the apex and `www`
records (and `beta.` with a beta). The `www` redirect to the apex is a rule in
the redirect ruleset of the stack that owns the zone, not a ruleset here.