## Adopting an existing zone

If the zone already has something this stack declares (CAA records, DNSSEC, a
zone ruleset for a phase this stack declares, or a zone setting), the first
apply has to adopt it, not create it. Before it applies, `infra.yml` checks its
plan against the zone and fails, naming each resource that would clash, when it
would create a CAA record, DNSSEC or a zone ruleset the zone already has.

1. In this repository, declare each existing resource with the values it has on
   the zone now (read them from the zone; never change a value while adopting),
   and add an `import` block for it in the same PR:

   ```hcl
   import {
     to = cloudflare_ruleset.security_headers
     id = "zones/<zone id>/<ruleset id>"
   }
   ```

   The ids take these forms: `zones/<zone id>/<ruleset id>` for a ruleset,
   `<zone id>/<record id>` for a DNS record, `<zone id>` for DNSSEC and
   `<zone id>/<setting id>` for a zone setting.
2. The plan must show imports only: no create, change or destroy. If a value
   differs, fix the declaration here to match Cloudflare, not the other way
   round.
3. Merge it, and let `infra.yml` apply it.
4. In the stack that owned the resources until now, release each one in a PR
   of its own, after step 3 has applied. Replace its resource block with:

   ```hcl
   removed {
     from = cloudflare_ruleset.security_headers

     lifecycle {
       destroy = false
     }
   }
   ```

   Its plan must show only "will no longer be managed". Until step 3 has
   applied, nothing is released, so the zone always has an owner.