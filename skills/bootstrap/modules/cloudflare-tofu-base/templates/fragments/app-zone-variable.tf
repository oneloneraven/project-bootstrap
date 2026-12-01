
variable "app_zone_name" {
  description = "The zone the app is served from."
  type        = string
  default     = "{{zone_name}}"
}
