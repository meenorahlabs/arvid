# The team role: what the group may do in the meetings container, and where.
# Plan-only tests with a mocked azurerm provider: no credentials, nothing real.
# These tests are run with Terraform 1.17.3; Terraform 1.5 cannot run them.
# A mock plan leaves the ids of new resources unknown, so the storage account,
# the container and the role definition get fixed ids here: the assignment's
# scope and role can then be compared with them exactly.

mock_provider "azurerm" {}

override_data {
  target = data.azurerm_resource_group.arvid
  values = {
    id       = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme-arvid"
    name     = "acme-arvid"
    location = "swedencentral"
  }
}

override_resource {
  target          = azurerm_storage_account.meetings
  override_during = plan
  values = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme-arvid/providers/Microsoft.Storage/storageAccounts/acmearvidmeetings"
  }
}

override_resource {
  target          = azurerm_storage_container.meetings
  override_during = plan
  values = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme-arvid/providers/Microsoft.Storage/storageAccounts/acmearvidmeetings/blobServices/default/containers/meetings"
  }
}

override_resource {
  target          = azurerm_role_definition.team_member
  override_during = plan
  values = {
    role_definition_resource_id = "/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Authorization/roleDefinitions/44444444-4444-4444-4444-444444444444"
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
  app_client_id       = "33333333-3333-3333-3333-333333333333"
}

run "the_team_role_has_exactly_four_data_actions" {
  command = plan

  assert {
    condition     = azurerm_role_definition.team_member.name == "Arvid team member (acme)"
    error_message = "The role name carries the company."
  }
  assert {
    condition = (
      length(azurerm_role_definition.team_member.permissions) == 1 &&
      sort(azurerm_role_definition.team_member.permissions[0].data_actions) == sort([
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read",
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write",
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/add/action",
        "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/delete",
      ])
    )
    error_message = "Exactly read, write, add and delete of blobs: nothing more, no wildcard."
  }
  assert {
    condition     = !contains(azurerm_role_definition.team_member.permissions[0].data_actions, "Microsoft.Storage/storageAccounts/blobServices/containers/write")
    error_message = "No containers/write: members get no right on the container itself."
  }
  assert {
    condition     = length(azurerm_role_definition.team_member.permissions[0].actions) == 0
    error_message = "No control-plane actions."
  }
  assert {
    condition = (
      azurerm_role_definition.team_member.scope == data.azurerm_resource_group.arvid.id &&
      length(azurerm_role_definition.team_member.assignable_scopes) == 1 &&
      azurerm_role_definition.team_member.assignable_scopes[0] == data.azurerm_resource_group.arvid.id
    )
    error_message = "Scope and the one assignable scope are the resource group."
  }
}

run "the_team_role_is_given_to_the_group_on_the_container_only" {
  command = plan

  assert {
    condition     = azurerm_role_assignment.team_member.scope == azurerm_storage_container.meetings.id
    error_message = "The role is assigned on the meetings container, not the storage account or the resource group."
  }
  assert {
    condition     = azurerm_role_assignment.team_member.role_definition_id == azurerm_role_definition.team_member.role_definition_resource_id
    error_message = "The assignment gives the team role."
  }
  assert {
    condition     = azurerm_role_assignment.team_member.principal_id == "11111111-1111-1111-1111-111111111111" && azurerm_role_assignment.team_member.principal_type == "Group"
    error_message = "The group gets the role as a Group."
  }
}

run "with_ai_off_the_team_role_is_still_made" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition     = azurerm_role_definition.team_member.name == "Arvid team member (acme)"
    error_message = "The team role does not depend on ai."
  }
  assert {
    condition     = azurerm_role_assignment.team_member.scope == azurerm_storage_container.meetings.id
    error_message = "The team role's assignment does not depend on ai."
  }
}
