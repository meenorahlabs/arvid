locals {
  rg_name = var.resource_group_name != null ? var.resource_group_name : "${var.company}-arvid"
  tags    = merge({ app = "arvid" }, var.tags)

  # Microsoft's fixed ids for the APIs the app signs in to. They are the same in
  # every tenant. The scope ids are looked up, not written here.
  cognitive_services_app_id = "7d312290-28c8-473c-a0ed-8e53749b6d6d"
  storage_app_id            = "e406a681-f3d4-42a8-90b6-c2b029497af1" # Azure Storage

  # Microsoft Graph, for the sign-in itself (who is signed in, refresh tokens).
  graph_app_id  = "00000003-0000-0000-c000-000000000000"
  graph_sign_in = ["openid", "profile", "email", "offline_access"]
}

data "azurerm_client_config" "current" {}

# Whoever runs the script: becomes the owner of the group and the app.
data "azuread_client_config" "current" {}

# The tenant's domains, to catch a login to the wrong tenant before anything is made.
data "azuread_domains" "tenant" {}

# The Microsoft Cognitive Services API, which the AI resource accepts tokens for.
data "azuread_service_principal" "cognitive_services" {
  count = var.ai ? 1 : 0

  client_id = local.cognitive_services_app_id
}

# Microsoft Graph, which holds the sign-in permissions.
data "azuread_service_principal" "graph" {
  client_id = local.graph_app_id
}

# Azure Storage, which the meeting storage accepts tokens for. A tenant that has
# never used Storage may not have its service principal yet: then it is made.
# This is Microsoft's service principal, shared by the whole tenant: before an
# admin destroy, run `terraform state rm azuread_service_principal.storage`
# (see "Switching off" in the README), or every app loses its Azure Storage consent.
resource "azuread_service_principal" "storage" {
  client_id    = local.storage_app_id
  use_existing = true
}

# The resource group is always created, empty. The resource-group part fills it.
resource "azurerm_resource_group" "arvid" {
  name     = local.rg_name
  location = var.location
  tags     = local.tags

  lifecycle {
    precondition {
      condition     = contains(data.azuread_domains.tenant.domains[*].domain_name, var.org_domain)
      error_message = "org_domain is not a domain of the Microsoft Entra tenant you are logged in to. Run `az login` with the right account, or fix org_domain."
    }
    precondition {
      condition     = data.azurerm_client_config.current.tenant_id == data.azuread_client_config.current.tenant_id
      error_message = "The Azure subscription belongs to a different Microsoft Entra tenant than the one you are logged in to. Use a subscription of your own tenant."
    }
  }
}

# Owner on the resource group only, for whoever runs the resource-group part.
resource "azurerm_role_assignment" "resource_group_owner" {
  count = var.resource_group_owner_object_id != "" ? 1 : 0

  scope                = azurerm_resource_group.arvid.id
  role_definition_name = "Owner"
  principal_id         = var.resource_group_owner_object_id
}

# The group. People are NOT managed here: add and remove them in the Entra admin
# center (or with `az ad group member add`).
resource "azuread_group" "arvid" {
  display_name       = var.group_display_name
  description        = var.ai ? "People who may use Arvid and its AI." : "People who may use Arvid."
  security_enabled   = true
  mail_enabled       = false
  assignable_to_role = false
  owners             = [data.azuread_client_config.current.object_id]

  prevent_duplicate_names = true
}

# The Arvid app registration: one tenant, a public desktop client, no secret.
resource "azuread_application" "arvid" {
  display_name     = var.app_display_name
  sign_in_audience = "AzureADMyOrg"
  owners           = [data.azuread_client_config.current.object_id]

  prevent_duplicate_names = true

  # What the app asks the person to allow: use the AI as themselves. Only with ai.
  dynamic "required_resource_access" {
    for_each = data.azuread_service_principal.cognitive_services[*]
    content {
      resource_app_id = local.cognitive_services_app_id

      resource_access {
        id   = required_resource_access.value.oauth2_permission_scope_ids["user_impersonation"]
        type = "Scope"
      }
    }
  }

  # Read and write team meetings in the storage as the person.
  required_resource_access {
    resource_app_id = local.storage_app_id

    resource_access {
      id   = azuread_service_principal.storage.oauth2_permission_scope_ids["user_impersonation"]
      type = "Scope"
    }
  }

  # The sign-in itself: the ID token (who is signed in) and refresh tokens.
  required_resource_access {
    resource_app_id = local.graph_app_id

    dynamic "resource_access" {
      for_each = local.graph_sign_in
      content {
        id   = data.azuread_service_principal.graph.oauth2_permission_scope_ids[resource_access.value]
        type = "Scope"
      }
    }
  }

  # The desktop app signs in through the system browser and listens on the
  # loopback address (http://127.0.0.1:<port>; Entra ignores the port).
  public_client {
    redirect_uris = ["http://localhost", "http://127.0.0.1"]
  }
}

# The app's presence in this tenant.
resource "azuread_service_principal" "arvid" {
  client_id                    = azuread_application.arvid.client_id
  app_role_assignment_required = var.enforce_app_assignment
  owners                       = [data.azuread_client_config.current.object_id]
}

# Admin consent for everyone: nobody sees a consent page for the AI, the storage
# or the sign-in.
resource "azuread_service_principal_delegated_permission_grant" "ai" {
  count = var.ai ? 1 : 0

  service_principal_object_id          = azuread_service_principal.arvid.object_id
  resource_service_principal_object_id = data.azuread_service_principal.cognitive_services[0].object_id
  claim_values                         = ["user_impersonation"]
}

resource "azuread_service_principal_delegated_permission_grant" "storage" {
  service_principal_object_id          = azuread_service_principal.arvid.object_id
  resource_service_principal_object_id = azuread_service_principal.storage.object_id
  claim_values                         = ["user_impersonation"]
}

resource "azuread_service_principal_delegated_permission_grant" "sign_in" {
  service_principal_object_id          = azuread_service_principal.arvid.object_id
  resource_service_principal_object_id = data.azuread_service_principal.graph.object_id
  claim_values                         = local.graph_sign_in
}

# With enforce_app_assignment: the group is the list of people who may sign in.
resource "azuread_app_role_assignment" "group_sign_in" {
  count = var.enforce_app_assignment ? 1 : 0

  app_role_id         = "00000000-0000-0000-0000-000000000000" # default access
  principal_object_id = azuread_group.arvid.object_id
  resource_object_id  = azuread_service_principal.arvid.object_id
}
