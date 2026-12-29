// One organisation, a public Next.js app and a separate, private sync worker.
// Reuse existing infrastructure in this resource group. No IAM or firewall changes.
param environmentName string
@description('Region of the existing Container Apps environment.')
param location string
param registryName string
param vaultName string
param identityName string
@minLength(2)
@maxLength(24)
param name string
@description('Content digests, including the sha256: prefix, of the two reviewed linux/amd64 images.')
@minLength(71)
@maxLength(71)
param applicationDigest string
@minLength(71)
@maxLength(71)
param workerDigest string
@description('Directory containing the employees and the single-tenant Entra app.')
param directoryId string
param botAppId string
@allowed(['gemini', 'openai'])
param provider string
param model string
param retentionDays string
@minValue(1)
@maxValue(100)
param poolSize int = 5
@description('Bind the same approved Teams policy to both processes.')
param enableTeamsPolicy bool = false
@description('Separate existing worker identity for delegated refresh grants. Leave empty for library sync only.')
param backgroundIdentityName string = ''

resource hosting 'Microsoft.App/managedEnvironments@2025-01-01' existing = {
  name: environmentName
}
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
}
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: vaultName
}
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: identityName
}

var origin = 'https://${name}.${hosting.properties.defaultDomain}'
var roles = ['application', 'worker']
var enableBackgroundGrants = !empty(backgroundIdentityName) && toLower(backgroundIdentityName) != toLower(identityName)
var roleIdentities = {
  application: identity.id
  worker: enableBackgroundGrants ? resourceId('Microsoft.ManagedIdentity/userAssignedIdentities', backgroundIdentityName) : identity.id
}
var workerSecrets = enableBackgroundGrants ? [
  { name: 'DIRAYA_BACKGROUND_GRANTS', secretRef: 'diraya-background-grants' }
] : []
var sharedSecrets = concat([
  { name: 'DIRAYA_DATABASE_URL', secretRef: 'diraya-database-url' }
  { name: 'DIRAYA_ORGANISATION', secretRef: 'diraya-organisation' }
  { name: 'DIRAYA_APP_SECRET', secretRef: 'diraya-app-secret' }
  { name: 'DIRAYA_MODEL_API_KEY', secretRef: 'diraya-model-api-key' }
  { name: 'DIRAYA_EMPLOYEES', secretRef: 'diraya-employees' }
], (enableTeamsPolicy || enableBackgroundGrants) ? [
  { name: 'DIRAYA_TEAMS_POLICY', secretRef: 'diraya-teams-policy' }
] : [])
var appSecrets = [
  { name: 'DIRAYA_SOURCE_ADMINS', secretRef: 'diraya-source-admins' }
]
var sharedEnv = [
  { name: 'DIRAYA_TENANT_ID', value: directoryId }
  { name: 'DIRAYA_APP_ID', value: botAppId }
  { name: 'DIRAYA_MODEL_PROVIDER', value: provider }
  { name: 'DIRAYA_MODEL', value: model }
  { name: 'DIRAYA_RETENTION_DAYS', value: retentionDays }
  { name: 'DIRAYA_DATABASE_POOL_SIZE', value: string(poolSize) }
]
var appEnv = [
  { name: 'DIRAYA_ADMIN_ORIGIN', value: origin }
  { name: 'PORT', value: '3000' }
]
var probes = [
  {
    type: 'Startup'
    tcpSocket: { port: 3000 }
    periodSeconds: 5
    failureThreshold: 30
  }
  {
    type: 'Readiness'
    httpGet: { path: '/api/ready', port: 3000, scheme: 'HTTP' }
    timeoutSeconds: 5
    periodSeconds: 10
    failureThreshold: 3
  }
  {
    type: 'Liveness'
    tcpSocket: { port: 3000 }
    periodSeconds: 30
    failureThreshold: 3
  }
]

resource apps 'Microsoft.App/containerApps@2025-01-01' = [for role in roles: {
  name: role == 'application' ? name : '${name}-worker'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${roleIdentities[role]}': {}
    }
  }
  properties: {
    environmentId: hosting.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: role == 'application' ? {
        external: true
        allowInsecure: false
        targetPort: 3000
        transport: 'auto'
      } : null
      registries: [
        { server: registry.properties.loginServer, identity: roleIdentities[role] }
      ]
      secrets: [for item in concat(sharedSecrets, role == 'application' ? appSecrets : workerSecrets): {
        name: item.secretRef
        keyVaultUrl: '${vault.properties.vaultUri}secrets/${item.secretRef}'
        identity: roleIdentities[role]
      }]
    }
    template: {
      // Employee tokens and browser sessions live in memory. The worker must keep polling.
      scale: { minReplicas: 1, maxReplicas: 1 }
      terminationGracePeriodSeconds: 90
      containers: [
        {
          name: role
          image: '${registry.properties.loginServer}/diraya/${role}@${role == 'application' ? applicationDigest : workerDigest}'
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: concat(sharedEnv, sharedSecrets, role == 'application' ? concat(appEnv, appSecrets) : workerSecrets)
          probes: role == 'application' ? probes : []
        }
      ]
    }
  }
}]

output messagingEndpoint string = '${origin}/api/teams'
output adminRedirect string = '${origin}/admin/sign-in'
output readiness string = '${origin}/api/ready'
