load('prompts.js');

function execute() {
    var defs = translationDefaultStyleDefinitions();
    var styles = [];
    for (var i = 0; i < defs.length; i++) {
        styles.push({
            id: defs[i].id,
            name: defs[i].name,
            description: defs[i].description
        });
    }
    return Response.success(styles);
}