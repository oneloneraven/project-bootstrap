1. The zone `{{zone_name}}` is active on Cloudflare and managed by another
   project's stack, and nothing answers on `{{app_host}}` yet.{{fragment_infra_readme_apex_setup}}
2. Create the R2 state credentials and the GitHub secrets and variables, and
   add this project's entries to Coraxia's policies (the credentials below):
   `node <plugin>/skills/bootstrap/scripts/coraxia-policy.mjs <project dir>`
   prints them.
3. Run "Bootstrap OpenTofu state bucket".
4. Run "Infra" (dispatch it, or merge a change under `infra/`).
5. In the dashboard, check the Worker's Preview URLs setting is on.