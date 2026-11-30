locals {
  cloudflare_cas = ["letsencrypt.org", "pki.goog", "ssl.com", "sectigo.com"]
  caa_records = merge(
    { for ca in local.cloudflare_cas : "issue-${ca}" => { tag = "issue", value = ca } },
    { for ca in local.cloudflare_cas : "issuewild-${ca}" => { tag = "issuewild", value = ca } },
  )
}

resource "cloudflare_dns_record" "app_caa" {
  for_each = local.caa_records
  zone_id  = data.cloudflare_zone.app.id
  name     = var.app_zone_name
  type     = "CAA"
  ttl      = 3600
  data = {
    flags = 0
    tag   = each.value.tag
    value = each.value.value
  }
}