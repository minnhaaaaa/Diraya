// Opt-in self-service deployment. Use existing infrastructure in this resource
// group and grant each identity pull and per-secret read access before rollout.
param environmentName string
@description('Region of the existing Container Apps environment.')
param location string
param registryName string
param vaultName string
@minLength(1)
param identityName string
@description('Separate existing identity for the private PostgreSQL provisioner.')
@minLength(1)
param provisionerIdentityName string
@minLength(2)
@maxLength(20)
param name string
@description('Content digests, including the sha256: prefix, of the two reviewed linux/amd64 images.')
@minLength(71)
@maxLength(71)
param applicationDigest string
@minLength(71)
@maxLength(71)
param workerDigest string
@minLength(36)
@maxLength(36)
param botAppId string
@description('Home directory of the shared Teams application.')
@minLength(36)
@maxLength(36)
param botTenantId string
@description('Limit setup to the bot home directory for single-tenant Microsoft trial registrations.')
param singleTenantPilot bool = false
@minLength(1)
param defaultOpenAIModel string
@minLength(1)
param defaultGeminiModel string
@description('Optional customer-editable model defaults. Leave empty to ask the administrator for a model ID.')
param defaultClaudeModel string = ''
param defaultGrokModel string = ''
@description('Published Teams package manifest ID. Leave empty to keep installation manual.')
param teamsManifestId string = ''
@description('Existing Azure Bot OAuth connection for Teams employee sign-in.')
@minLength(1)
@maxLength(64)
param teamsOAuthConnection string = 'Diraya'
@description('Enable only with a dedicated Cloudflare Workers Free account and no paid upgrade.')
param workersFreeConfirmed bool = false
@description('Initial retention choice shown to administrators. Use none or a positive day count.')
@minLength(1)
param defaultRetentionDays string
@minValue(1)
param maxOrganisations int
@description('Connection budget per application or worker, including two control connections.')
@minValue(4)
@maxValue(100)
param poolSize int = 2 + 2 * maxOrganisations
param smallApplication bool = false
param smallWorker bool = false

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
resource provisioner 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: toLower(trim(provisionerIdentityName)) != toLower(trim(identityName))
    ? provisionerIdentityName
    : fail('Use a distinct provisioner identity.')
}

var origin = 'https://${name}.${hosting.properties.defaultDomain}'
var roles = ['application', 'worker', 'provisioner']
var roleIdentities = { application: identity.id, worker: identity.id, provisioner: provisioner.id }
var small = { application: smallApplication, worker: smallWorker, provisioner: true }
var sharedSecrets = [
  { name: 'DIRAYA_CONTROL_URL', secretRef: 'diraya-control-url' }
  { name: 'DIRAYA_SETUP_KEY', secretRef: 'diraya-setup-key' }
]
var runtimeSecrets = concat(sharedSecrets, [
  { name: 'DIRAYA_APP_SECRET', secretRef: 'diraya-app-secret' }
  { name: 'DIRAYA_SETUP_PROFILE', secretRef: 'diraya-setup-profile' }
], workersFreeConfirmed ? [
  { name: 'DIRAYA_WORKERS_AI_TOKEN', secretRef: 'diraya-workers-ai-token' }
  { name: 'DIRAYA_CLOUDFLARE_ACCOUNT_ID', secretRef: 'diraya-cloudflare-account-id' }
] : [])
var provisionerSecrets = concat(sharedSecrets, [
  { name: 'DIRAYA_PROVISION_URL', secretRef: 'diraya-provision-url' }
])
var roleSecrets = { application: runtimeSecrets, worker: runtimeSecrets, provisioner: provisionerSecrets }
var sharedEnv = concat([
  { name: 'DIRAYA_MAX_ORGANISATIONS', value: string(maxOrganisations) }
], singleTenantPilot ? [
  { name: 'DIRAYA_SETUP_TENANT_ID', value: toLower(botTenantId) }
] : [])
var runtimeEnv = concat(sharedEnv, empty(teamsManifestId) ? [] : [
  { name: 'DIRAYA_TEAMS_MANIFEST_ID', value: toLower(teamsManifestId) }
], [
  // ARM string(bool) emits True or False. The runtime requires a lowercase literal.
  { name: 'DIRAYA_WORKERS_FREE_CONFIRMED', value: workersFreeConfirmed ? 'true' : 'false' }
  { name: 'DIRAYA_ADMIN_ORIGIN', value: origin }
  { name: 'DIRAYA_APP_ID', value: toLower(botAppId) }
  { name: 'DIRAYA_BOT_TENANT_ID', value: toLower(botTenantId) }
  {
    name: 'DIRAYA_DATABASE_POOL_SIZE'
    value: poolSize >= 2 + 2 * maxOrganisations ? string(poolSize) : fail('Reserve two connections per organisation plus two for control.')
  }
])
var appEnv = concat(runtimeEnv, empty(defaultClaudeModel) ? [] : [
  { name: 'DIRAYA_DEFAULT_CLAUDE_MODEL', value: defaultClaudeModel }
], empty(defaultGrokModel) ? [] : [
  { name: 'DIRAYA_DEFAULT_GROK_MODEL', value: defaultGrokModel }
], [
  { name: 'PORT', value: '3000' }
  { name: 'DIRAYA_TEAMS_OAUTH_CONNECTION', value: teamsOAuthConnection }
  { name: 'DIRAYA_DEFAULT_OPENAI_MODEL', value: defaultOpenAIModel }
  { name: 'DIRAYA_DEFAULT_GEMINI_MODEL', value: defaultGeminiModel }
  { name: 'DIRAYA_DEFAULT_RETENTION_DAYS', value: defaultRetentionDays }
])
var roleEnv = { application: appEnv, worker: runtimeEnv, provisioner: sharedEnv }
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
  name: role == 'application' ? name : '${name}-${role}'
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
      secrets: [for item in roleSecrets[role]: {
        name: item.secretRef
        keyVaultUrl: '${vault.properties.vaultUri}secrets/${item.secretRef}'
        identity: roleIdentities[role]
      }]
    }
    template: {
      // Setup sessions are process-local. Both private services poll their own queues.
      scale: { minReplicas: 1, maxReplicas: 1 }
      terminationGracePeriodSeconds: 90
      containers: [
        {
          name: role
          image: role == 'application'
            ? '${registry.properties.loginServer}/diraya/application@${applicationDigest}'
            : '${registry.properties.loginServer}/diraya/worker@${workerDigest}'
          command: role == 'provisioner' ? ['node', 'src/provision-start.ts'] : null
          resources: small[role] ? { cpu: json('0.25'), memory: '0.5Gi' } : { cpu: json('0.5'), memory: '1Gi' }
          env: concat(roleEnv[role], roleSecrets[role])
          probes: role == 'application' ? probes : []
        }
      ]
    }
  }
}]

output messagingEndpoint string = '${origin}/api/teams'
output adminRedirect string = '${origin}/admin/sign-in'
output setup string = '${origin}/setup'
output setupRedirect string = '${origin}/setup/microsoft'
output consentRedirect string = '${origin}/setup/consent'
output watchRedirect string = '${origin}/setup/watch'
output readiness string = '${origin}/api/ready'
