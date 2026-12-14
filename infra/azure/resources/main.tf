locals {
  ai_account_name = var.ai_account_name != null ? var.ai_account_name : "${var.company}-arvid-ai"
  tags            = merge({ app = "arvid" }, var.tags)

  # Storage account names allow lowercase letters and digits only, 3 to 24.
  storage_account_name = var.storage_account_name != null ? var.storage_account_name : "${replace(var.company, "-", "")}arvidmeetings"

  # The version deployed for each model chat_model accepts (variables.tf lists the same names).
  chat_model_versions = {
    "gpt-5.6-terra" = "2026-07-09"
    "gpt-5.4-mini"  = "2026-03-17"
  }
}

# The empty resource group the admin part made. Read, never changed.
data "azurerm_resource_group" "arvid" {
  name = var.resource_group_name
}

# The AI resource: Foundry (kind AIServices). Keys are switched off, so the only
# way in is a Microsoft Entra sign-in plus an Azure role. The web address needs a
# custom subdomain; Entra sign-in does not work on the regional address.
resource "azurerm_cognitive_account" "ai" {
  name                = local.ai_account_name
  location            = data.azurerm_resource_group.arvid.location
  resource_group_name = data.azurerm_resource_group.arvid.name
  kind                = "AIServices"
  sku_name            = "S0"

  custom_subdomain_name         = local.ai_account_name
  local_auth_enabled            = false
  public_network_access_enabled = true

  tags = local.tags
}

# The chat model: summaries and image descriptions. It is the only model that needs
# quota. Off with deploy_chat_model = false while the subscription has none.
# Live transcription is Voice Live (see outputs.tf): no deployment, no quota.
# The deployment is named after its model, so a change of chat_model replaces it.
resource "azurerm_cognitive_deployment" "chat" {
  count = var.deploy_chat_model ? 1 : 0

  name                 = var.chat_model
  cognitive_account_id = azurerm_cognitive_account.ai.id

  model {
    format  = "OpenAI"
    name    = var.chat_model
    version = local.chat_model_versions[var.chat_model]
  }

  # Azure moves the deployment to a newer version only when this one expires.
  version_upgrade_option = "OnceCurrentVersionExpired"

  lifecycle {
    ignore_changes = [model[0].version]
  }

  sku {
    name     = "DataZoneStandard"
    capacity = var.chat_capacity
  }
}

# The group comes from the admin part as an object id. Add the group. Additive
# only: nobody else's access changes.
resource "azurerm_role_assignment" "group_ai_user" {
  scope                = azurerm_cognitive_account.ai.id
  role_definition_name = var.ai_user_role
  principal_id         = var.group_object_id
  principal_type       = "Group"
}

# The usage log: a Log Analytics workspace, and the AI resource sends its audit
# and request logs there. Voice Live rows hold no transcript; the README covers chat rows.
resource "azurerm_log_analytics_workspace" "arvid" {
  name                = "${data.azurerm_resource_group.arvid.name}-logs"
  location            = data.azurerm_resource_group.arvid.location
  resource_group_name = data.azurerm_resource_group.arvid.name
  sku                 = "PerGB2018"
  retention_in_days   = var.log_retention_days

  # No shared-key writes: only Entra-authenticated senders can add to the log.
  local_authentication_enabled = false

  tags = local.tags
}

resource "azurerm_monitor_diagnostic_setting" "ai" {
  name                       = "arvid-usage"
  target_resource_id         = azurerm_cognitive_account.ai.id
  log_analytics_workspace_id = azurerm_log_analytics_workspace.arvid.id

  enabled_log {
    category = "Audit"
  }
  enabled_log {
    category = "RequestResponse"
  }

  enabled_metric {
    category = "AllMetrics"
  }
}

# Who may read the usage log.
resource "azurerm_role_assignment" "log_reader" {
  for_each = toset(var.log_reader_object_ids)

  scope                = azurerm_log_analytics_workspace.arvid.id
  role_definition_name = "Log Analytics Reader"
  principal_id         = each.key
}

# A budget for this resource group only. It sends emails, it never stops anything.
resource "azurerm_consumption_budget_resource_group" "arvid" {
  name              = "${data.azurerm_resource_group.arvid.name}-monthly"
  resource_group_id = data.azurerm_resource_group.arvid.id
  amount            = var.budget_amount
  time_grain        = "Monthly"

  time_period {
    # Azure wants the first of a month. The month the script first runs.
    start_date = formatdate("YYYY-MM-01'T'00:00:00'Z'", timestamp())
  }

  dynamic "notification" {
    for_each = [
      { threshold = 50, type = "Actual" },
      { threshold = 90, type = "Actual" },
      { threshold = 100, type = "Actual" },
      { threshold = 100, type = "Forecasted" },
    ]
    content {
      operator       = "GreaterThanOrEqualTo"
      threshold      = notification.value.threshold
      threshold_type = notification.value.type
      contact_emails = var.budget_emails
    }
  }

  lifecycle {
    ignore_changes = [time_period]
  }
}

# The meeting storage: one account, keys off, Entra as the default sign-in. The
# container is made through the control plane, so the person running this part
# needs no data role.
resource "azurerm_storage_account" "meetings" {
  name                = local.storage_account_name
  location            = data.azurerm_resource_group.arvid.location
  resource_group_name = data.azurerm_resource_group.arvid.name

  account_kind             = "StorageV2"
  account_tier             = "Standard"
  account_replication_type = "LRS"

  shared_access_key_enabled       = false
  default_to_oauth_authentication = true
  allow_nested_items_to_be_public = false
  https_traffic_only_enabled      = true
  min_tls_version                 = "TLS1_2"

  # Soft delete also keeps the old content when a blob is overwritten, which is
  # what makes the write-only role safe enough.
  blob_properties {
    delete_retention_policy {
      days = 30
    }
    container_delete_retention_policy {
      days = 30
    }
  }

  tags = local.tags

  lifecycle {
    precondition {
      condition     = can(regex("^[a-z0-9]{3,24}$", local.storage_account_name))
      error_message = "The storage account name must be 3 to 24 lowercase letters and digits. Without storage_account_name it is derived from company (hyphens dropped) plus \"arvidmeetings\"; a long company makes it too long, so set storage_account_name."
    }
  }
}

resource "azurerm_storage_container" "meetings" {
  name                  = "meetings"
  storage_account_id    = azurerm_storage_account.meetings.id
  container_access_type = "private"
}

# The group may create and replace files in the container, and nothing else:
# no read, list or delete. The role's name includes the company because role
# names are unique in the tenant. Its scope is the resource group, which a
# resource-group Owner may use.
resource "azurerm_role_definition" "meetings_writer" {
  name        = "Arvid meetings writer (${var.company})"
  scope       = data.azurerm_resource_group.arvid.id
  description = "Create and replace meeting files in the Arvid meetings container. No read, list or delete."

  permissions {
    actions = []
    data_actions = [
      "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write",
      "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/add/action",
    ]
  }

  assignable_scopes = [data.azurerm_resource_group.arvid.id]
}

resource "azurerm_role_assignment" "meetings_writer" {
  scope              = azurerm_storage_container.meetings.id
  role_definition_id = azurerm_role_definition.meetings_writer.role_definition_resource_id
  principal_id       = var.group_object_id
  principal_type     = "Group"
}

# Who read, wrote or deleted what, from day one.
resource "azurerm_monitor_diagnostic_setting" "meetings" {
  name                       = "arvid-storage-usage"
  target_resource_id         = "${azurerm_storage_account.meetings.id}/blobServices/default"
  log_analytics_workspace_id = azurerm_log_analytics_workspace.arvid.id

  enabled_log {
    category = "StorageRead"
  }
  enabled_log {
    category = "StorageWrite"
  }
  enabled_log {
    category = "StorageDelete"
  }
}

# Nobody deletes the AI by accident. The lock waits for everything else, so
# `terraform destroy` removes it first.
resource "azurerm_management_lock" "arvid" {
  count = var.lock_resource_group ? 1 : 0

  name       = "arvid-do-not-delete"
  scope      = data.azurerm_resource_group.arvid.id
  lock_level = "CanNotDelete"
  notes      = "Arvid's AI and meeting storage. Remove this lock first, or run terraform destroy."

  depends_on = [
    azurerm_cognitive_deployment.chat,
    azurerm_monitor_diagnostic_setting.ai,
    azurerm_role_assignment.group_ai_user,
    azurerm_role_assignment.log_reader,
    azurerm_consumption_budget_resource_group.arvid,
    azurerm_storage_account.meetings,
    azurerm_storage_container.meetings,
    azurerm_role_definition.meetings_writer,
    azurerm_role_assignment.meetings_writer,
    azurerm_monitor_diagnostic_setting.meetings,
  ]
}
