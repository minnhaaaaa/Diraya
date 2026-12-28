// Optional first step in a new, dedicated application resource group.
// No role assignments, credentials, PostgreSQL changes or Bot registration.
param location string
param environmentName string
param identityName string
@minLength(5)
@maxLength(50)
param registryName string
@description('Select the tier verified for this subscription. The 12-month registry benefit applies to Standard.')
@allowed(['Basic', 'Standard'])
param registrySku string
@minLength(3)
@maxLength(24)
param vaultName string

resource hosting 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: environmentName
  location: location
  properties: {
    // The CLI maps --logs-destination none to null. ARM rejects the string 'none'.
    appLogsConfiguration: { destination: null }
    workloadProfiles: [
      { name: 'Consumption', workloadProfileType: 'Consumption' }
    ]
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: registryName
  location: location
  sku: { name: registrySku }
  properties: {
    adminUserEnabled: false
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: vaultName
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    accessPolicies: []
  }
}

resource runtime 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: identityName
  location: location
}

output defaultDomain string = hosting.properties.defaultDomain
output registryServer string = registry.properties.loginServer
output runtimePrincipalId string = runtime.properties.principalId
