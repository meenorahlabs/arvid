terraform {
  required_version = ">= 1.5.0"

  # Where the state lives is chosen at init time, outside the repo:
  #   terraform init -backend-config="path=<a private folder>/resources.tfstate"
  backend "local" {}

  required_providers {
    # No azuread provider on purpose: a guest who owns only the resource group
    # may not be able to read the directory. The group comes in as an object id.
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  subscription_id = var.subscription_id

  features {
    storage {
      # Never read the storage account through the data plane: the person
      # running this part owns the resource group and needs no data role.
      data_plane_available = false
    }
  }

  # A resource-group Owner cannot register resource providers, so nothing is
  # registered here. The admin part registers them.
  resource_provider_registrations = "none"

  storage_use_azuread = true
}
