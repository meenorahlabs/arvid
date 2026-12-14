terraform {
  required_version = ">= 1.5.0"

  # Where the state lives is chosen at init time, outside the repo:
  #   terraform init -backend-config="path=<a private folder>/admin.tfstate"
  backend "local" {}

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.0"
    }
  }
}

provider "azurerm" {
  subscription_id = var.subscription_id

  features {}

  # Register only what Arvid needs, and not the 100+ providers azurerm
  # registers by default. Registering needs rights that Owner has; it never
  # switches anything off. The resource-group part cannot do this, so it is done
  # here.
  resource_provider_registrations = "none"
  # microsoft.insights is lowercase on purpose: azurerm matches the names the
  # Azure API returns, and a different spelling is skipped without an error.
  resource_providers_to_register = [
    "Microsoft.CognitiveServices",
    "Microsoft.OperationalInsights",
    "microsoft.insights",
    "Microsoft.Consumption",
    "Microsoft.Storage",
  ]
}

provider "azuread" {
  # Nothing else is set here. Credentials come from `az login`; the tenant is
  # the one the login is signed in to.
}
