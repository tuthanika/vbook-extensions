load('prompts.js');
load('endpoints.js');

function execute() {
    var providerId = getActiveProviderId();
    var models = getProviderModels(providerId);
    return Response.success(models);
}