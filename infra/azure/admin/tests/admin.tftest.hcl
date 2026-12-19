# Plan-only tests of the admin part with mocked azurerm and azuread providers:
# no credentials, nothing real.
# These tests are run with Terraform 1.17.3; Terraform 1.5 cannot run them.
# Run: terraform -chdir=infra/azure/admin init -backend=false
#      terraform -chdir=infra/azure/admin test
# The directory lookups get fixed values, and so do the ids a mock plan would
# leave unknown (the storage service principal's scope ids, the group's and the
# app's ids), so the app's permissions and the outputs can be compared exactly.

mock_provider "azurerm" {}
mock_provider "azuread" {}

override_data {
  target = data.azurerm_client_config.current
  values = {
    tenant_id = "22222222-2222-2222-2222-222222222222"
  }
}

override_data {
  target = data.azuread_client_config.current
  values = {
    tenant_id = "22222222-2222-2222-2222-222222222222"
    object_id = "55555555-5555-5555-5555-555555555555"
  }
}

override_data {
  target = data.azuread_domains.tenant
  values = {
    domains = [{ domain_name = "example.com" }]
  }
}

override_data {
  target = data.azuread_service_principal.cognitive_services
  values = {
    object_id                   = "66666666-6666-6666-6666-666666666666"
    oauth2_permission_scope_ids = { user_impersonation = "a0000000-0000-0000-0000-000000000001" }
  }
}

override_data {
  target = data.azuread_service_principal.graph
  values = {
    object_id = "77777777-7777-7777-7777-777777777777"
    oauth2_permission_scope_ids = {
      openid         = "c0000000-0000-0000-0000-000000000001"
      profile        = "c0000000-0000-0000-0000-000000000002"
      email          = "c0000000-0000-0000-0000-000000000003"
      offline_access = "c0000000-0000-0000-0000-000000000004"
    }
  }
}

override_resource {
  target          = azuread_service_principal.storage
  override_during = plan
  values = {
    object_id                   = "88888888-8888-8888-8888-888888888888"
    oauth2_permission_scope_ids = { user_impersonation = "b0000000-0000-0000-0000-000000000001" }
  }
}

override_resource {
  target          = azuread_group.arvid
  override_during = plan
  values = {
    object_id = "11111111-1111-1111-1111-111111111111"
  }
}

override_resource {
  target          = azuread_application.arvid
  override_during = plan
  values = {
    client_id = "33333333-3333-3333-3333-333333333333"
  }
}

variables {
  company         = "acme"
  org_domain      = "example.com"
  subscription_id = "00000000-0000-0000-0000-000000000000"
}

run "with_ai_off_the_app_asks_no_ai_permission" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition     = length(data.azuread_service_principal.cognitive_services[*]) == 0
    error_message = "With ai = false the AI service is not looked up: a tenant without it must still apply."
  }
  assert {
    condition = sort([for r in azuread_application.arvid.required_resource_access : r.resource_app_id]) == sort([
      "e406a681-f3d4-42a8-90b6-c2b029497af1",
      "00000003-0000-0000-c000-000000000000",
    ])
    error_message = "With ai = false the app asks Azure Storage and Microsoft Graph only."
  }
  assert {
    condition     = length(azuread_service_principal_delegated_permission_grant.ai[*]) == 0
    error_message = "With ai = false there is no AI consent."
  }
  assert {
    condition = (
      sort(azuread_service_principal_delegated_permission_grant.storage.claim_values) == sort(["user_impersonation"]) &&
      sort(azuread_service_principal_delegated_permission_grant.sign_in.claim_values) == sort(["openid", "profile", "email", "offline_access"])
    )
    error_message = "With ai = false the storage and sign-in consents stay."
  }
  assert {
    condition = sort(flatten([for r in azuread_application.arvid.required_resource_access : [for a in r.resource_access : a.id]])) == sort([
      "b0000000-0000-0000-0000-000000000001",
      "c0000000-0000-0000-0000-000000000001",
      "c0000000-0000-0000-0000-000000000002",
      "c0000000-0000-0000-0000-000000000003",
      "c0000000-0000-0000-0000-000000000004",
    ])
    error_message = "With ai = false the scopes asked are user_impersonation of Storage and the four sign-in scopes."
  }
  assert {
    condition     = !strcontains(azuread_group.arvid.description, "AI")
    error_message = "With ai = false the group's description names no AI."
  }
  assert {
    condition = (
      azuread_application.arvid.fallback_public_client_enabled != true &&
      sort(azuread_application.arvid.public_client[0].redirect_uris) == sort(["http://localhost", "http://127.0.0.1"])
    )
    error_message = "The app signs in through the browser to the loopback address only: no device code, no other redirect."
  }
}

run "with_ai_on_the_app_asks_for_the_ai_the_storage_and_the_sign_in" {
  command = plan

  variables {
    ai = true
  }

  assert {
    condition = sort([for r in azuread_application.arvid.required_resource_access : r.resource_app_id]) == sort([
      "7d312290-28c8-473c-a0ed-8e53749b6d6d",
      "e406a681-f3d4-42a8-90b6-c2b029497af1",
      "00000003-0000-0000-c000-000000000000",
    ])
    error_message = "With ai = true the app asks Cognitive Services, Azure Storage and Microsoft Graph."
  }
  assert {
    condition = sort(flatten([for r in azuread_application.arvid.required_resource_access : [for a in r.resource_access : a.id]])) == sort([
      "a0000000-0000-0000-0000-000000000001",
      "b0000000-0000-0000-0000-000000000001",
      "c0000000-0000-0000-0000-000000000001",
      "c0000000-0000-0000-0000-000000000002",
      "c0000000-0000-0000-0000-000000000003",
      "c0000000-0000-0000-0000-000000000004",
    ])
    error_message = "The scopes asked are user_impersonation of the AI and of Storage, and the four sign-in scopes."
  }
  assert {
    condition     = length(azuread_service_principal_delegated_permission_grant.ai[*]) == 1 && sort(one(azuread_service_principal_delegated_permission_grant.ai[*].claim_values)) == sort(["user_impersonation"])
    error_message = "With ai = true the AI consent is made."
  }
}

run "with_ai_not_set_the_app_asks_for_the_ai" {
  command = plan

  assert {
    condition     = length(azuread_application.arvid.required_resource_access) == 3 && length(azuread_service_principal_delegated_permission_grant.ai[*]) == 1
    error_message = "ai defaults to true."
  }
}

run "a_domain_outside_the_tenant_is_refused" {
  command = plan

  variables {
    org_domain = "other.example.org"
  }

  expect_failures = [azurerm_resource_group.arvid]
}

run "a_subscription_of_another_tenant_is_refused" {
  command = plan

  override_data {
    target = data.azurerm_client_config.current
    values = {
      tenant_id = "99999999-9999-9999-9999-999999999999"
    }
  }

  expect_failures = [azurerm_resource_group.arvid]
}

run "a_company_of_24_characters_is_taken" {
  command = plan

  variables {
    company = "abcdefghijklmnopqrstuvwx"
  }

  assert {
    condition     = azurerm_resource_group.arvid.name == "abcdefghijklmnopqrstuvwx-arvid"
    error_message = "A 24-character company is the longest allowed."
  }
}

run "a_company_of_25_characters_is_refused" {
  command = plan

  variables {
    company = "abcdefghijklmnopqrstuvwxy"
  }

  expect_failures = [var.company]
}

run "the_admin_part_prints_the_app_client_id_for_the_handover" {
  command = plan

  assert {
    condition     = output.app_client_id == "33333333-3333-3333-3333-333333333333"
    error_message = "app_client_id is the app registration's client id."
  }
  assert {
    condition     = strcontains(output.next_steps, "app_client_id") && strcontains(output.next_steps, "33333333-3333-3333-3333-333333333333")
    error_message = "The next steps hand app_client_id, with its value, to whoever runs the resource-group part."
  }
  assert {
    condition     = strcontains(output.next_steps, "terraform output -raw oauth_clients_json > oauth-clients.json") && strcontains(output.next_steps, "ai.json")
    error_message = "With ai on, the next steps save oauth-clients.json and send it with ai.json."
  }
}

run "with_ai_off_the_admin_part_prints_the_app_client_id" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition     = output.app_client_id == "33333333-3333-3333-3333-333333333333" && strcontains(output.next_steps, "app_client_id")
    error_message = "app_client_id is printed and handed over with ai = false too."
  }
  assert {
    condition     = !strcontains(output.next_steps, "quota")
    error_message = "With ai = false there is no chat model, so the next steps ask for no quota."
  }
  assert {
    condition     = !strcontains(output.next_steps, "ai.json") && !strcontains(output.next_steps, "oauth-clients.json")
    error_message = "With ai = false people use Arvid accounts: only the team file is handed out, no ai.json and no oauth-clients.json."
  }
}
