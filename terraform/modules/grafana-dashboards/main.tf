# Folder + dashboards-as-code. Dashboard JSON files stay in grafana/*-dashboard.json; this module
# resolves the datasource placeholder and strips the import-only __inputs block.
terraform {
  required_providers {
    grafana = { source = "grafana/grafana" }
  }
}

variable "folder_title" {
  type = string
}

variable "folder_uid" {
  type = string
}

variable "datasource_uid" {
  description = "UID substituted for the DS_PROMETHEUS placeholder in dashboard JSON."
  type        = string
}

variable "dashboard_files" {
  description = "slug => path of a dashboard JSON file. The slug names the Terraform instance only; uid/title come from the JSON."
  type        = map(string)
  validation {
    condition     = alltrue([for k in keys(var.dashboard_files) : can(regex("^[a-z][a-z0-9]*(-[a-z0-9]+)*$", k))])
    error_message = "dashboard slugs must be lowercase kebab-case."
  }
}

resource "grafana_folder" "this" {
  uid   = var.folder_uid
  title = var.folder_title
}

locals {
  dashboards = {
    for slug, path in var.dashboard_files : slug => {
      for k, v in jsondecode(replace(file(path), "$${DS_PROMETHEUS}", var.datasource_uid)) : k => v
      if k != "__inputs"
    }
  }
}

resource "grafana_dashboard" "this" {
  for_each    = local.dashboards
  folder      = grafana_folder.this.uid
  overwrite   = true
  config_json = jsonencode(each.value)
}

output "folder_uid" { value = grafana_folder.this.uid }
output "dashboard_urls" { value = { for k, d in grafana_dashboard.this : k => d.url } }
