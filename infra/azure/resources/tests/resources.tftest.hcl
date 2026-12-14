# Plan-only tests with a mocked azurerm provider: no credentials, nothing real.
# Run: terraform -chdir=infra/azure/resources init -backend=false
#      terraform -chdir=infra/azure/resources test

mock_provider "azurerm" {}

# The resource group exists already (the admin part made it). A mock would
# return random strings for its id and location, so give them sensible values.
override_data {
  target = data.azurerm_resource_group.arvid
  values = {
    id       = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme-arvid"
    name     = "acme-arvid"
    location = "swedencentral"
  }
}

variables {
  subscription_id     = "00000000-0000-0000-0000-000000000000"
  resource_group_name = "acme-arvid"
  group_object_id     = "11111111-1111-1111-1111-111111111111"
  org_domain          = "example.com"
  company             = "acme"
  budget_amount       = 200
  budget_emails       = ["it@example.com"]
}

run "plans_with_the_required_inputs" {
  command = plan

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmearvidmeetings"
    error_message = "The storage name should be derived from the company."
  }
  assert {
    condition     = azurerm_consumption_budget_resource_group.arvid.amount == 200
    error_message = "The budget is always created."
  }
}

run "storage_account_has_keys_off_and_is_private" {
  command = plan

  assert {
    condition     = azurerm_storage_account.meetings.shared_access_key_enabled == false
    error_message = "Shared keys must be off."
  }
  assert {
    condition     = azurerm_storage_account.meetings.default_to_oauth_authentication == true
    error_message = "Entra must be the default sign-in."
  }
  assert {
    condition     = azurerm_storage_account.meetings.allow_nested_items_to_be_public == false
    error_message = "No public blobs."
  }
  assert {
    condition     = azurerm_storage_account.meetings.https_traffic_only_enabled == true && azurerm_storage_account.meetings.min_tls_version == "TLS1_2"
    error_message = "HTTPS only, TLS 1.2."
  }
  assert {
    condition     = azurerm_storage_account.meetings.account_kind == "StorageV2" && azurerm_storage_account.meetings.location == "swedencentral"
    error_message = "StorageV2 in the input location."
  }
  assert {
    condition     = azurerm_storage_account.meetings.blob_properties[0].delete_retention_policy[0].days == 30 && azurerm_storage_account.meetings.blob_properties[0].container_delete_retention_policy[0].days == 30
    error_message = "Blob and container soft delete are 30 days."
  }
}

run "container_is_private" {
  command = plan

  assert {
    condition     = azurerm_storage_container.meetings.name == "meetings" && azurerm_storage_container.meetings.container_access_type == "private"
    error_message = "The container is private and named meetings."
  }
}

run "custom_role_has_exactly_the_two_write_data_actions" {
  command = plan

  assert {
    condition     = azurerm_role_definition.meetings_writer.name == "Arvid meetings writer (acme)"
    error_message = "The role name carries the company."
  }
  assert {
    condition = (
      length(azurerm_role_definition.meetings_writer.permissions) == 1 &&
      toset(azurerm_role_definition.meetings_writer.permissions[0].data_actions) == toset([
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write",
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/add/action",
      ])
    )
    error_message = "Exactly write and add: no read, list or delete."
  }
  assert {
    condition     = length(azurerm_role_definition.meetings_writer.permissions[0].actions) == 0
    error_message = "No control-plane actions."
  }
  assert {
    condition     = azurerm_role_definition.meetings_writer.scope == data.azurerm_resource_group.arvid.id && azurerm_role_definition.meetings_writer.assignable_scopes[0] == data.azurerm_resource_group.arvid.id
    error_message = "Scope and assignable scope are the resource group."
  }
  assert {
    condition     = azurerm_role_assignment.meetings_writer.principal_id == "11111111-1111-1111-1111-111111111111" && azurerm_role_assignment.meetings_writer.principal_type == "Group"
    error_message = "The group gets the role as a Group."
  }
}

run "ai_role_keeps_principal_type_group" {
  command = plan

  assert {
    condition     = azurerm_role_assignment.group_ai_user.principal_type == "Group"
    error_message = "The AI role is for a Group."
  }
}

# Not asserted here: the container's storage_account_id and the diagnostic
# setting's target ("<account id>/blobServices/default"). Both are built from the
# account's id, which a mock plan leaves unknown. validate checks the arguments;
# the live run checks the rest.
run "blob_service_logs_go_to_the_workspace" {
  command = plan

  assert {
    condition     = toset([for l in azurerm_monitor_diagnostic_setting.meetings.enabled_log : l.category]) == toset(["StorageRead", "StorageWrite", "StorageDelete"])
    error_message = "Read, write and delete are logged."
  }
}

run "the_lock_is_on_by_default" {
  command = plan

  assert {
    condition     = length(azurerm_management_lock.arvid) == 1
    error_message = "The lock is on by default."
  }
}

run "a_hyphenated_company_derives_a_valid_name" {
  command = plan

  variables {
    company = "acme-co"
  }

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmecoarvidmeetings"
    error_message = "Hyphens are dropped from the derived name."
  }
}

run "a_given_storage_name_is_used" {
  command = plan

  variables {
    storage_account_name = "acmemeetings"
  }

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmemeetings"
    error_message = "A given name wins."
  }
}

run "a_derived_name_that_is_too_long_is_refused" {
  command = plan

  variables {
    company = "acme-very-long-company"
  }

  expect_failures = [azurerm_storage_account.meetings]
}

run "an_invalid_given_storage_name_is_refused" {
  command = plan

  variables {
    storage_account_name = "Acme-Meetings"
  }

  expect_failures = [var.storage_account_name]
}

run "a_zero_budget_is_refused" {
  command = plan

  variables {
    budget_amount = 0
  }

  expect_failures = [var.budget_amount]
}

run "a_negative_budget_is_refused" {
  command = plan

  variables {
    budget_amount = -5
  }

  expect_failures = [var.budget_amount]
}

run "a_fractional_budget_is_refused" {
  command = plan

  variables {
    budget_amount = 10.5
  }

  expect_failures = [var.budget_amount]
}

run "no_budget_emails_is_refused" {
  command = plan

  variables {
    budget_emails = []
  }

  expect_failures = [var.budget_emails]
}

run "ai_json_carries_the_meeting_storage_block" {
  command = plan

  assert {
    condition     = jsondecode(output.ai_json).meetingStorage == { vendor = "azure", account = "acmearvidmeetings", container = "meetings", audio = false }
    error_message = "meetingStorage is part of ai_json."
  }
  assert {
    condition     = jsondecode(output.ai_json).vendor == "azure" && jsondecode(output.ai_json).signIn.domain == "example.com"
    error_message = "Today's shape stays."
  }
}
