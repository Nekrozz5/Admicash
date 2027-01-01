const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const cdk = require('aws-cdk-lib');
const { Template } = require('aws-cdk-lib/assertions');
const { NetworkStack } = require('../../infra/lib/network-stack');
const { EcsStack } = require('../../infra/lib/ecs-stack');

function sintetizar(context = {}) {
    const env = { account: '111111111111', region: 'us-east-2' };
    const arn = 'arn:aws:secretsmanager:us-east-2:111111111111:secret:';
    const app = new cdk.App({ context: {
        imageTag: 'v3.13.3', backupBucketName: 'backups-prueba',
        appSecretArn: arn + 'app-abcdef', rdsMasterSecretArn: arn + 'master-abcdef',
        tenantHostSuffix: 'pos.test', allowedOrigins: 'pos.test', ...context
    } });
    const network = new NetworkStack(app, 'Red', { env, allowedCidr: '192.0.2.1/32' });
    const stack = new EcsStack(app, 'Prueba', {
        env, vpc: network.vpc, applicationSecurityGroup: network.applicationSecurityGroup,
        loadBalancerSecurityGroup: network.loadBalancerSecurityGroup
    });
    return Template.fromStack(stack).toJSON().Resources;
}

test('solo la web recibe la conexión limitada del POS y el panel queda cerrado', () => {
    const resources = sintetizar({
        imageTag: 'v3.14.0', recoveryImageTag: 'restore-3.13.3-r2',
        disableDevAlb: 'true', cloudflaredTokenSecretArn: 'arn:aws:secretsmanager:us-east-2:111111111111:secret:tunel-abcdef',
        tenantHostSuffix: 'admicash.com', allowedOrigins: 'admicash.com,*.admicash.com',
        demoTag: 'build-demo-ecs-test', entradaTag: 'build-demo-entrada-test'
    });
    let web = 0, mantenimiento = 0;
    for (const [id, task] of Object.entries(resources)) {
        if (task.Type !== 'AWS::ECS::TaskDefinition') continue;
        for (const c of task.Properties.ContainerDefinitions) {
            const secretos = c.Secrets ?? [];
            const control = secretos.filter(s => s.Name === 'CONTROL_DATABASE_URL');
            if (c.Name !== 'App' || id.startsWith('Demo')) {
                assert.doesNotMatch(JSON.stringify(secretos), /CONTROL_DATABASE_URL/);
                continue;
            }
            assert.equal(control.length, 1);
            const esWeb = id.startsWith('TaskDefinition');
            const clave = esWeb ? 'POS_CONTROL_DATABASE_URL' : 'CONTROL_DATABASE_URL';
            assert.ok(control[0].ValueFrom.endsWith(':' + clave + '::'));
            assert.equal(JSON.stringify(secretos).match(/CONTROL_DATABASE_URL::/g)?.length, 1);
            if (esWeb) {
                web++;
                assert.equal(c.Environment.find(v => v.Name === 'PANEL_HABILITADO')?.Value, 'false');
                assert.doesNotMatch(JSON.stringify(secretos), /RESTORE_DATABASE_URL|RDS_MASTER|PANEL_SESSION/);
            } else mantenimiento++;
        }
    }
    assert.deepEqual([web, mantenimiento], [1, 4]);
});

function politica(resources) {
    const [, policy] = Object.entries(resources).find(([id]) => id.startsWith('RestoreTaskTaskRoleDefaultPolicy'));
    return policy.Properties.PolicyDocument.Statement;
}

test('la imagen de mantenimiento aísla el registro central sin cambiar el servicio web', () => {
    const recoveryImageTag = 'restore-3.13.3-r2';
    const resources = sintetizar({ recoveryImageTag });
    const tasks = Object.entries(resources).filter(([, r]) => r.Type === 'AWS::ECS::TaskDefinition');
    assert.equal(tasks.length, 5);
    for (const [id, task] of tasks) {
        const [container] = task.Properties.ContainerDefinitions;
        const tag = id.startsWith('TaskDefinition') ? 'v3.13.3' : recoveryImageTag;
        assert.ok(JSON.stringify(container.Image).includes('/programa-cajas:' + tag));
        if (id.startsWith('ControlRecoveryTask')) {
            assert.deepEqual(container.Command, ['node', 'scripts/control-recovery.js']);
            assert.deepEqual(container.Secrets.map(s => s.Name), ['CONTROL_DATABASE_URL', 'RESTORE_DATABASE_URL']);
            assert.match(JSON.stringify(task.Properties.TaskRoleArn), /ControlRecoveryRole/);
        }
    }
    const [policy] = Object.entries(resources).filter(([id, r]) =>
        id.startsWith('ControlRecoveryRole') && r.Type === 'AWS::IAM::Policy').map(([, r]) => r.Properties.PolicyDocument);
    assert.deepEqual(policy.Statement.map(s => s.Action), ['s3:PutObject', 's3:GetObjectVersion']);
    assert.deepEqual(policy.Statement[0].Condition, { StringEquals: { 's3:x-amz-server-side-encryption': 'AES256' } });
    for (const s of policy.Statement) {
        assert.equal(s.Resource['Fn::Join'][1].at(-1), ':s3:::backups-prueba/control_plane/control-*.dump');
    }
    assert.throws(() => sintetizar({ recoveryImageTag: 'latest' }), /recoveryImageTag/);
});

test('solo la recuperación usa la imagen dedicada y los permisos de la pareja actual', () => {
    const resources = sintetizar();
    const tasks = Object.entries(resources).filter(([, r]) => r.Type === 'AWS::ECS::TaskDefinition');
    assert.equal(tasks.length, 4);
    for (const [id, task] of tasks) {
        const image = JSON.stringify(task.Properties.ContainerDefinitions[0].Image);
        assert.match(image, id.startsWith('RestoreTask') ? /programa-cajas:restore-3\.13\.3-1bf13a491f4e/ : /programa-cajas:v3\.13\.3/);
    }
    const statements = politica(resources);
    assert.equal(statements.length, 3);
    for (const [i, ref] of ['tresaromas', 'cafeteria-local-20261216'].entries()) {
        const s = statements[i];
        assert.equal(s.Action, 'secretsmanager:GetSecretValue');
        assert.deepEqual(s.Resource['Fn::Join'][1].slice(-2), [{ Ref: 'TenantSecretPrefix' }, '/' + ref + '-??????']);
        assert.deepEqual(s.Condition, {
            StringEqualsIfExists: { 'secretsmanager:VersionStage': 'AWSCURRENT' },
            Null: { 'secretsmanager:VersionId': 'true' }
        });
    }
    assert.equal(statements[2].Action, 's3:GetObjectVersion');
    assert.deepEqual(statements[2].Resource.map(r => r['Fn::Join'][1].at(-1)),
        ['cafeteria', 'tresaromas'].map(slug => ':s3:::backups-prueba/' + slug + '/caja-backup-' + slug + '-*.dump'));
});

test('r5 · solo el restaurador recibe el alias y los permisos de la nueva pareja', () => {
    const ctx = { restorePair: 'piloto', restorePilotSlug: 'piloto-1', recoveryImageTag: 'restore-3.13.3-r5' };
    const recursos = sintetizar(ctx);
    const permisos = JSON.stringify(politica(recursos));
    assert.match(permisos, /piloto-1-\?{6}/);
    assert.match(permisos, /cafeteria-local-20261216-\?{6}/);
    assert.match(permisos, /piloto-1\/caja-backup-piloto-1-\*\.dump/);
    assert.doesNotMatch(permisos, /tresaromas|verificacion-rds/);
    let tareas = 0;
    for (const [id, r] of Object.entries(recursos)) {
        if (r.Type !== 'AWS::ECS::TaskDefinition') continue;
        for (const c of r.Properties.ContainerDefinitions) {
            const valor = c.Environment?.find(e => e.Name === 'RESTORE_PILOT_SLUG')?.Value;
            if (id.startsWith('RestoreTask')) {
                tareas++;
                assert.equal(valor, ctx.restorePilotSlug);
            } else assert.equal(valor, undefined);
        }
    }
    assert.equal(tareas, 1);
    for (const cambio of [{ restorePilotSlug: 'tresaromas' }, { restorePilotSlug: 'otro/*' },
        { restorePair: 'actual' }, { recoveryImageTag: 'restore-3.13.3-r4' }]) {
        assert.throws(() => sintetizar({ ...ctx, ...cambio }), /restorePair|RESTORE_PILOT_SLUG/);
    }
});

test('otra versión usa su propia imagen y el par histórico solo se activa explícitamente', () => {
    const resources = sintetizar({ imageTag: 'v3.14.0', restorePair: 'historica' });
    const [, task] = Object.entries(resources).find(([id, r]) => id.startsWith('RestoreTask') && r.Type === 'AWS::ECS::TaskDefinition');
    assert.match(JSON.stringify(task.Properties.ContainerDefinitions[0].Image), /programa-cajas:v3\.14\.0/);
    const policy = JSON.stringify(politica(resources));
    assert.match(policy, /verificacion-rds/);
    assert.doesNotMatch(policy, /tresaromas|cafeteria-local/);
    assert.throws(() => sintetizar({ restorePair: 'otro' }), /restorePair/);
    assert.throws(() => sintetizar({ restoreProbeSecretName: 'tenants/tresaromas/propietario' }), /restoreProbeSecretName/);
});

test('mantenimiento conserva la web con túnel y solo cambia la imagen de las tres tareas existentes', () => {
    const tunnel = { disableDevAlb: 'true',
        cloudflaredTokenSecretArn: 'arn:aws:secretsmanager:us-east-2:111111111111:secret:tunnel-abcdef' };
    const antes = sintetizar(tunnel);
    const despues = sintetizar({ ...tunnel, recoveryImageTag: 'restore-3.13.3-r2' });
    const nuevas = Object.keys(despues).filter(id => !antes[id]);
    assert.deepEqual(nuevas.map(id => despues[id].Type).sort(),
        ['AWS::ECS::TaskDefinition', 'AWS::IAM::Policy', 'AWS::IAM::Role']);
    for (const [id, resource] of Object.entries(antes)) {
        if (/^(BackupTask|RestoreTask|TenantMigrationTask)/.test(id) && resource.Type === 'AWS::ECS::TaskDefinition') {
            const image = despues[id].Properties.ContainerDefinitions[0].Image;
            assert.match(JSON.stringify(image), /programa-cajas:restore-3\.13\.3-r2/);
            resource.Properties.ContainerDefinitions[0].Image = image;
        }
        assert.deepEqual(despues[id], resource, id);
    }
});

test('al pasar de r2 a r4 solo cambian las imágenes de las cuatro tareas de mantenimiento', () => {
    const contexto = {
        imageTag: 'v3.14.0', entradaTag: 'build-demo-entrada-3-14-0', demoTag: 'build-demo-ecs-split-1',
        tenantHostSuffix: 'admicash.com', allowedOrigins: 'admicash.com,*.admicash.com', disableDevAlb: 'true',
        cloudflaredTokenSecretArn: 'arn:aws:secretsmanager:us-east-2:' + '1'.repeat(12) + ':secret:tunel-abcdef'
    };
    const actual = sintetizar({ ...contexto, recoveryImageTag: 'restore-3.13.3-r2' });
    const candidata = sintetizar({ ...contexto, recoveryImageTag: 'restore-3.13.3-r4' });
    let cambios = 0;
    for (const [id, recurso] of Object.entries(actual)) {
        if (recurso.Type !== 'AWS::ECS::TaskDefinition') continue;
        const contenedor = recurso.Properties.ContainerDefinitions[0];
        if (!JSON.stringify(contenedor.Image).includes('programa-cajas:restore-3.13.3-r2')) continue;
        const imagen = candidata[id].Properties.ContainerDefinitions[0].Image;
        assert.equal(JSON.stringify(imagen), JSON.stringify(contenedor.Image).replace('-r2', '-r4'));
        contenedor.Image = imagen;
        cambios++;
    }
    assert.equal(cambios, 4);
    assert.deepEqual(candidata, actual);
});

// Las únicas interfaces externas del ensayo son dobles locales. Un comando inesperado falla.
function ensayoShell(t) {
    const bin = mkdtempSync(join(tmpdir(), 'pos-plan-'));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const fake = (name, body) => writeFileSync(join(bin, name), '#!/bin/bash\n' + body, { mode: 0o700 });
    fake('aws', `
case "$1 $2 $*" in
  "cloudformation describe-stacks "*RestoreTaskDefinitionArn*) echo arn:aws:ecs:us-east-2:prueba:task-definition/restore:5; exit ;;
  "ecs describe-task-definition "*RESTORE_PILOT_SLUG*) echo "$PILOTO_REMOTO"; exit ;;
  "cloudformation describe-stacks "*TenantSecretPrefix*) echo "$PREFIJO"; exit ;;
  "cloudformation describe-stacks "*DemoServiceName*) echo ProgramaCajasEcsDev-DemoService-prueba; exit ;;
  "ecs describe-services "*DemoService-prueba*) printf "demo\\t0\\t0\\t%s\\n" "$PENDIENTES"; exit ;;
  "ecs describe-task-definition "*build-demo-entrada-3-14-0*|"ecs describe-task-definition "*build-demo-entrada-3-15-1*) printf "3\\t%s\\n" "$ENTRADA"; exit ;;
  "ecs describe-task-definition "*build-demo-ecs-split-1*) printf "1\\t%s\\n" "$DEMO"; exit ;;
esac
case "$1 $2" in
  "sts get-caller-identity") echo arn:aws:iam::195920580707:user/jairo-admin ;;
  "cloudformation describe-stacks") echo 'cluster web None' ;;
  "ecs describe-services") echo 'revision 1 1' ;;
  "ecs describe-task-definition") echo "195920580707.dkr.ecr.us-east-2.amazonaws.com/programa-cajas:$WEB $TUNELES" ;;
  "secretsmanager describe-secret") echo arn:aws:secretsmanager:us-east-2:111111111111:secret:prueba-abcdef ;;
  "ecr describe-images") echo "$REMOTO" ;;
  "ecr get-login-password") exit 0 ;;
  *) echo "Operación inesperada $1 $2" >&2; exit 72 ;;
esac`);
    fake('curl', 'echo 192.0.2.1');
    fake('docker', `
case "$1" in
  info|login) exit 0 ;;
  image) echo "$LOCAL" ;;
  tag|push) echo "$@" ;;
  *) exit 73 ;;
esac`);
    fake('npx', 'echo "$@"');
    const digest = 'sha256:' + 'a'.repeat(64);
    return (script, args, env = {}) => spawnSync('bash', [join(__dirname, '../../deploy', script), ...args], {
        encoding: 'utf8', env: { PATH: bin + ':' + process.env.PATH, WEB: 'v3.13.3',
            RESTORE_DIGEST: digest, LOCAL: digest, REMOTO: digest, TUNELES: '1', ...env }
    });
}

test('recovery diff y plan no arrancan el servicio ni ejecutan el cambio', t => {
    const ejecutar = ensayoShell(t);
    const diff = ejecutar('aws-dev.sh', ['recovery', 'diff']);
    assert.equal(diff.status, 0, diff.stderr);
    assert.match(diff.stdout, /cdk diff ProgramaCajasEcsDev .*--exclusively .*--method=template/);
    assert.match(diff.stdout, /imageTag=v3\.13\.3 /);
    assert.match(diff.stdout, /recoveryImageTag=restore-3\.13\.3-r2 /);
    assert.match(diff.stdout, /disableDevAlb=true/);
    assert.doesNotMatch(diff.stdout, /cdk deploy/);
    const plan = ejecutar('aws-dev.sh', ['recovery', 'plan']);
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /cdk deploy ProgramaCajasEcsDev .*--exclusively .*--method=prepare-change-set/);
    assert.doesNotMatch(plan.stdout, /execute-change-set|--require-approval never/);
    for (const env of [{ WEB: 'v3.14.0' }, { TUNELES: '0' }, { REMOTO: 'otro' }, { RESTORE_DIGEST: '' }, { RESTORE_PAIR: 'historica' }]) {
        const intento = ejecutar('aws-dev.sh', ['recovery', 'plan'], env);
        assert.notEqual(intento.status, 0);
        assert.doesNotMatch(intento.stdout, /cdk deploy/);
    }
    assert.notEqual(ejecutar('aws-dev.sh', ['recovery', 'plan', '--apply']).status, 0);
});

test('r5 · los planes requieren la pareja y el alias del piloto sin ejecutar cambios', t => {
    const ejecutar = ensayoShell(t);
    const entorno = { RECOVERY_IMAGE_TAG: 'restore-3.13.3-r5', RESTORE_PAIR: 'piloto', RESTORE_PILOT_SLUG: 'piloto-1',
        WEB: 'v3.14.0', ENTRADA: '1', DEMO: '1', PENDIENTES: '0', PREFIJO: 'programa-cajas/dev/tenants' };
    for (const accion of ['diff', 'plan']) {
        const plan = ejecutar('aws-dev.sh', ['recovery', accion], entorno);
        assert.equal(plan.status, 0, plan.stderr);
        assert.match(plan.stdout, /restorePair=piloto -c restorePilotSlug=piloto-1 /);
        assert.doesNotMatch(plan.stdout, /execute-change-set|--require-approval never/);
        for (const cambio of [{ RESTORE_PAIR: 'actual' }, { RESTORE_PILOT_SLUG: 'panel' },
            { RESTORE_PILOT_SLUG: '' }, { RECOVERY_IMAGE_TAG: 'restore-3.13.3-r4' }]) {
            const r = ejecutar('aws-dev.sh', ['recovery', accion], { ...entorno, ...cambio });
            assert.notEqual(r.status, 0);
            assert.doesNotMatch(r.stdout, /cdk (deploy|diff)/);
        }
    }
    const envio = ejecutar('push-ecr.sh', [entorno.RECOVERY_IMAGE_TAG]);
    assert.equal(envio.status, 0, envio.stderr);
    assert.match(envio.stdout, /push .*:restore-3\.13\.3-r5/);
    const copia = 'cafeteria/caja-backup-cafeteria-s1-20261231T020000000Z-' + 'a'.repeat(36) + '.dump';
    const args = ['backup-restore', copia, 'v1', 'v30', '--probe', 'piloto-1', '--apply'];
    for (const alias of ['', 'tresaromas', 'otro']) {
        const rechazo = ejecutar('aws-dev.sh', args, { ...entorno, PILOTO_REMOTO: alias });
        assert.notEqual(rechazo.status, 0);
        assert.match(rechazo.stderr, /otra pareja/);
        assert.doesNotMatch(rechazo.stderr, /run-task/);
    }
});

test('la web conserva la pareja y revisión de las cuatro tareas sin volver de r5 a r2', () => {
    const ejecutar = (env = {}) => spawnSync('bash', ['-c', `
        source deploy/aws-dev.sh help >/dev/null
        stack_query() {
            printf '%s' "$ESTADO"
            for n in backup control migracion restore; do
                printf ' arn:aws:ecs:%s:%s:task-definition/%s:1' "$REGION" "$TARGET_ACCOUNT_ID" "$n"
            done
        }
        aws() {
            [[ $1 == ecs && $2 == describe-task-definition && $3 == --task-definition ]] || exit 80
            local tag=$TAG extra='[]'
            if [[ $4 == */migracion:1 && -n $MEZCLA ]]; then tag=$MEZCLA; fi
            if [[ $4 == */restore:1 || -n $AJENO ]]; then extra=$ALIAS_JSON; fi
            printf '{"estado":"ACTIVE","apps":[{"nombre":"App","imagen":"%s:%s","piloto":%s}]}' "$repo" "$tag" "$extra"
        }
        conservar_mantenimiento
        printf '%s %s %s' "$RECOVERY_IMAGE_TAG" "$RESTORE_PAIR" "\${RESTORE_PILOT_SLUG-}"
    `], {
        cwd: join(__dirname, '../..'), encoding: 'utf8',
        env: { PATH: process.env.PATH, ESTADO: 'UPDATE_COMPLETE', TAG: 'restore-3.13.3-r5',
            ALIAS_JSON: '[{"value":"piloto-1"}]', MEZCLA: '', AJENO: '', ...env }
    });
    const piloto = ejecutar();
    assert.equal(piloto.status, 0, piloto.stderr);
    assert.equal(piloto.stdout, 'restore-3.13.3-r5 piloto piloto-1');
    const original = ejecutar({ TAG: 'restore-3.13.3-r2', ALIAS_JSON: '[]' });
    assert.equal(original.status, 0, original.stderr);
    assert.equal(original.stdout, 'restore-3.13.3-r2 actual ');
    for (const cambio of [{ ESTADO: 'UPDATE_IN_PROGRESS' }, { MEZCLA: 'restore-3.13.3-r2' },
        { ALIAS_JSON: '[]' }, { ALIAS_JSON: '[{"value":"tresaromas"}]' }, { AJENO: '1' },
        { RESTORE_PAIR: 'actual' }, { RESTORE_PILOT_SLUG: 'otro' }, { RECOVERY_IMAGE_TAG: 'restore-3.13.3-r2' }]) {
        const r = ejecutar(cambio);
        assert.notEqual(r.status, 0);
        assert.equal(r.stdout, '');
        assert.doesNotMatch(r.stderr, /piloto-1/);
    }
});

test('la web 3.15.1 conserva su entrada y evita mezclar la pareja anterior al desplegar', t => {
    const ejecutar = ensayoShell(t);
    const entorno = { RECOVERY_IMAGE_TAG: 'restore-3.13.3-r4', WEB: 'v3.15.1', ENTRADA: '1', DEMO: '1',
        PENDIENTES: '0', PREFIJO: 'programa-cajas/dev/tenants' };
    const plan = ejecutar('aws-dev.sh', ['recovery', 'diff'], entorno);
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /imageTag=v3\.15\.1 /);
    assert.match(plan.stdout, /entradaTag=build-demo-entrada-3-15-1 /);
    const anterior = ejecutar('aws-dev.sh', ['up', '--version', '3.14.0'], entorno);
    assert.notEqual(anterior.status, 0);
    assert.match(anterior.stderr, /comprobante de su propia pareja/);
    assert.doesNotMatch(anterior.stdout, /cdk deploy/);
});

test('r4 exige selección explícita, una única etiqueta y el digest ensayado', t => {
    const ejecutar = ensayoShell(t);
    const etiqueta = 'restore-3.13.3-r4';
    const entorno = { RECOVERY_IMAGE_TAG: etiqueta, WEB: 'v3.14.0', ENTRADA: '1', DEMO: '1',
        PENDIENTES: '0', PREFIJO: 'programa-cajas/dev/tenants' };
    for (const accion of ['diff', 'plan']) {
        const plan = ejecutar('aws-dev.sh', ['recovery', accion], entorno);
        assert.equal(plan.status, 0, plan.stderr);
        assert.match(plan.stdout, /imageTag=v3\.14\.0 /);
        assert.match(plan.stdout, /entradaTag=build-demo-entrada-3-14-0 /);
        assert.match(plan.stdout, /demoTag=build-demo-ecs-split-1 /);
        assert.match(plan.stdout, /recoveryImageTag=restore-3\.13\.3-r4 /);
        assert.doesNotMatch(plan.stdout, /execute-change-set|--require-approval never/);
        const anterior = ejecutar('aws-dev.sh', ['recovery', accion], { ...entorno, RECOVERY_IMAGE_TAG: 'restore-3.13.3-r2' });
        assert.equal(anterior.status, 0, anterior.stderr);
        assert.match(anterior.stdout, /recoveryImageTag=restore-3\.13\.3-r2 /);
        for (const cambio of [{ RECOVERY_IMAGE_TAG: 'restore-3.13.3-r3' }, { RECOVERY_IMAGE_TAG: '' },
            { WEB: 'v3.13.3' }, { WEB: 'v3.15.0' }, { TUNELES: '0' }, { ENTRADA: '0' },
            { DEMO: '0' }, { PENDIENTES: '1' }, { PREFIJO: 'otro' }]) {
            const rechazo = ejecutar('aws-dev.sh', ['recovery', accion], { ...entorno, ...cambio });
            assert.notEqual(rechazo.status, 0);
            assert.doesNotMatch(rechazo.stdout, /cdk (deploy|diff)/);
        }
    }
    const distinto = ejecutar('aws-dev.sh', ['recovery', 'plan'], { ...entorno, REMOTO: 'otro' });
    assert.notEqual(distinto.status, 0);
    assert.doesNotMatch(distinto.stdout, /cdk deploy/);
    for (const env of [{ LOCAL: 'otra' }, { RESTORE_DIGEST: '' }]) {
        const invalida = ejecutar('push-ecr.sh', [etiqueta], env);
        assert.notEqual(invalida.status, 0);
        assert.doesNotMatch(invalida.stdout, /tag |push /);
    }
    assert.notEqual(ejecutar('push-ecr.sh', [etiqueta, 'alias']).status, 0);
    const publicada = ejecutar('push-ecr.sh', [etiqueta]);
    assert.equal(publicada.status, 0, publicada.stderr);
    assert.match(publicada.stdout, /tag sha256:a{64} .*:restore-3\.13\.3-r4/);
    assert.match(publicada.stdout, /push .*:restore-3\.13\.3-r4/);
});

test('la publicación usa el identificador ensayado sin reconstruir y exige el mismo digest en ECR', t => {
    const ejecutar = ensayoShell(t);
    const args = ['restore-3.13.3-r2'];
    const intento = ejecutar('push-ecr.sh', args, { LOCAL: 'otra' });
    assert.notEqual(intento.status, 0);
    assert.match(intento.stderr, /imagen local.*RESTORE_DIGEST/i);
    assert.doesNotMatch(intento.stderr, /Operación inesperada/);
    assert.doesNotMatch(intento.stdout, /tag |push /);
    const distinto = ejecutar('push-ecr.sh', args, { REMOTO: 'otro' });
    assert.notEqual(distinto.status, 0);
    assert.match(distinto.stderr, /digest publicado en ECR difiere/);
    const correcto = ejecutar('push-ecr.sh', args);
    assert.equal(correcto.status, 0, correcto.stderr);
    assert.match(correcto.stdout, /tag sha256:a{64} .*:restore-3\.13\.3-r2/);
    assert.match(correcto.stdout, /push .*:restore-3\.13\.3-r2/);
});
