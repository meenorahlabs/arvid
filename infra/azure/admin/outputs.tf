output "oauth_clients_json" {
  description = "The content of Arvid's oauth-clients.json: the Microsoft sign-in. No secret."
  value = jsonencode({
    microsoft = {
      tenantId = data.azuread_client_config.current.tenant_id
      clientId = azuread_application.arvid.client_id
    }
  })
}

output "group_id" {
  description = "The object id of the Arvid users group. Add people to it. The resource-group part takes it as group_object_id."
  value       = azuread_group.arvid.object_id
}

output "resource_group_name" {
  description = "The empty resource group. The resource-group part takes it as resource_group_name."
  value       = azurerm_resource_group.arvid.name
}

output "tenant_id" {
  description = "The Microsoft Entra tenant id. Whoever runs the resource-group part signs in to this tenant."
  value       = data.azuread_client_config.current.tenant_id
}

output "app_client_id" {
  description = "The client id of the Arvid sign-in app. The resource-group part takes it as app_client_id."
  value       = azuread_application.arvid.client_id
}

locals {
  # The steps after the handover list. The sign-in file and the chat model's
  # quota are only for ai = true.
  next_steps_after_handover = join("\n", var.ai ? [
    "  2. Save the sign-in file, then send it with the ai.json that the resource-group part prints:",
    "       terraform output -raw oauth_clients_json > oauth-clients.json",
    "  3. Add people to the group \"${var.group_display_name}\" in the Entra admin center.",
    "  4. Ask for quota for the chat model (the README has the form) before the resource-group part, or run it with deploy_chat_model = false.",
    ] : [
    "  2. Add people to the group \"${var.group_display_name}\" in the Entra admin center.",
  ])
}

output "next_steps" {
  description = "What to do after the admin part. The README has the details."
  value       = <<-EOT
    Still to do:
      1. Send these to whoever runs the resource-group part (infra/azure/resources):
           tenant_id           = ${data.azuread_client_config.current.tenant_id}
           subscription_id     = ${var.subscription_id}
           resource_group_name = ${azurerm_resource_group.arvid.name}
           group_object_id     = ${azuread_group.arvid.object_id}
           app_client_id       = ${azuread_application.arvid.client_id}
    ${local.next_steps_after_handover}
  EOT
}
