// Los dos ejecutables son simulados. Ejecutar sin red ni perfiles de usuario.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const entregas = [
    {
        tag: 'build-panel-sonda-37b32d2a182f3815',
        digest: 'sha256:37b32d2a182f3815593cc6463ca78f4c53baef955536c8e9b7fa34f189f30aac',
        sufijo: '', prueba: 'sonda.test.cjs'
    },
    {
        tag: 'build-panel-identidad-6aac16650dd78525',
        digest: 'sha256:6aac16650dd78525d7e5fa5514fc9b26073f3dcdb33168a8977ae70edee4afe4',
        sufijo: '-identidad', prueba: 'paquete.cjs'
    }
];

const aws = String.raw`#!/bin/bash
set -eu
echo "aws $1 $2" >> "$HOME/acciones"
[[ " $* " == *" --region us-east-2 "* ]] || exit 70
case "$1 $2" in
  'sts get-caller-identity')
    if [[ $CASO == identidad ]]; then echo otra; else echo "$IDENTIDAD"; fi ;;
  'ecr describe-repositories')
    if [[ $CASO == mutable ]]; then echo MUTABLE; else echo IMMUTABLE; fi ;;
  'ecr batch-get-image')
    [[ $CASO != error ]] || exit 71
    if [[ " $* " == *" --image-ids imageTag=$ETIQUETA "* ]]; then
      echo etiqueta >> "$HOME/acciones"
      if [[ $CASO == ocupada ]]; then printf '1\t0\tNone\n'; exit; fi
    elif [[ " $* " == *" --image-ids imageDigest=$DIGEST "* ]]; then
      echo digest >> "$HOME/acciones"
      if [[ $CASO == previa ]]; then printf '1\t0\tNone\n'; exit; fi
    else exit 72; fi
    if [[ $CASO == incompleta ]]; then printf '0\t0\tNone\n'
    elif [[ $CASO == denegada ]]; then printf '0\t1\tImageInaccessible\n'
    else printf '0\t1\tImageNotFound\n'; fi ;;
  'ecr get-login-password') echo simulado ;;
  'ecr describe-images')
    [[ " $* " == *" --image-ids imageTag=$ETIQUETA "* ]] || exit 73
    if [[ $CASO == ajena ]]; then printf 'otro\t1\t%s\n' "$ETIQUETA"
    elif [[ $CASO == compartida ]]; then printf '%s\t2\t%s\n' "$DIGEST" "$ETIQUETA"
    else printf '%s\t1\t%s\n' "$DIGEST" "$ETIQUETA"; fi ;;
  *) exit 74 ;;
esac
`;

const docker = String.raw`#!/bin/bash
set -eu
echo "docker $1" >> "$HOME/acciones"
case "$1" in
  info) ;;
  image)
    [[ $2 == inspect && $3 == --format && $# == 5 ]] || exit 75
    if [[ -f "$HOME/marcada" ]]; then
      [[ $5 == "$DESTINO" ]] || exit 75
    else
      [[ $5 == "$DIGEST" ]] || exit 75
    fi
    if [[ $CASO == distinta || ( $CASO == cambio && -f "$HOME/marcada" ) ]]; then
      echo "$DIGEST diferente"
    else echo "$DIGEST $DIGEST"; fi ;;
  login) read -r prueba; [[ $prueba == simulado ]] ;;
  tag)
    [[ $2 == "$DIGEST" && $3 == "$DESTINO" ]] || exit 76
    touch "$HOME/marcada" ;;
  push) [[ $2 == "$DESTINO" && -f "$HOME/marcada" ]] || exit 77 ;;
  *) exit 78 ;;
esac
`;

function simular({ tag, digest, prueba }, args, caso = 'normal') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrada-publicacion-'));
    try {
        for (const nombre of ['deploy/push-ecr.sh', 'deploy/aws-dev.sh', 'deploy/lib/aws-guard.sh',
            'deploy/lib/candidata.sh', 'deploy/demo/separada.sh', 'deploy/panel',
            'tests/entrada-panel/sonda.test.cjs', 'tests/entrada-panel/paquete.cjs']) {
            fs.cpSync(nombre, path.join(dir, nombre), { recursive: true });
        }
        if (caso === 'fuentes') fs.appendFileSync(path.join(dir, 'deploy/panel/entrada.cjs'), '\n');
        const casoLocal = path.join(dir, 'tests/entrada-panel', prueba);
        if (caso === 'prueba') fs.appendFileSync(casoLocal, '\n');
        if (caso === 'enlace') {
            fs.renameSync(casoLocal, casoLocal + '.orig');
            fs.symlinkSync(casoLocal + '.orig', casoLocal);
        }
        for (const [nombre, cuerpo] of Object.entries({ aws, docker })) {
            fs.writeFileSync(path.join(dir, nombre), cuerpo, { mode: 0o700 });
        }
        const cuenta = fs.readFileSync('deploy/push-ecr.sh', 'utf8').match(/^TARGET_ACCOUNT_ID=(\d+)$/m)[1];
        const env = {
            HOME: dir, TMPDIR: dir, PATH: dir + ':/usr/bin:/bin', CASO: caso,
            IDENTIDAD: 'arn:aws:iam::' + cuenta + ':user/jairo-admin',
            DESTINO: cuenta + '.dkr.ecr.us-east-2.amazonaws.com/programa-cajas:' + tag,
            ETIQUETA: tag, DIGEST: digest
        };
        fs.writeFileSync(path.join(dir, 'acciones'), '');
        const res = spawnSync('bash', args, { cwd: dir, env, timeout: 5000, encoding: 'utf8' });
        assert.ifError(res.error);
        const acciones = fs.readFileSync(path.join(dir, 'acciones'), 'utf8').trim();
        assert.doesNotMatch(acciones, /docker build|aws ecr batch-delete|aws ecs/);
        return { estado: res.status, acciones };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

for (const entrega of entregas) {
    const { tag, sufijo } = entrega;
    const subir = ['deploy/push-ecr.sh', tag];
    const plan = ['deploy/aws-dev.sh', 'panel', 'plan' + sufijo];
    const retirada = ['deploy/aws-dev.sh', 'panel', 'retirada' + sufijo];
    const ejecutar = (args, caso) => simular(entrega, args, caso);

    test(tag + ' · la publicación usa el digest exacto, una sola etiqueta y comprobación posterior', () => {
        const { estado, acciones } = ejecutar(subir);
        assert.equal(estado, 0, acciones);
        assert.equal(acciones.match(/docker push/g)?.length, 1);
        assert.match(acciones, /etiqueta\naws ecr batch-get-image\ndigest/);
        assert.match(acciones, /docker tag\ndocker image\ndocker push\naws ecr describe-images$/);
    });

    test(tag + ' · solo lectura antes y después, incluso si ya no están las fuentes originales al retirar', () => {
        for (const [orden, caso] of [[plan, 'normal'], [retirada, 'fuentes']]) {
            const { estado, acciones } = ejecutar(orden, caso);
            assert.equal(estado, 0, acciones);
            assert.doesNotMatch(acciones, /login|docker tag|docker push/);
            assert.match(acciones, orden === plan ? /etiqueta\naws ecr batch-get-image\ndigest/ : /describe-images/);
        }
    });

    test(tag + ' · una etiqueta no aprobada o con alias nunca alcanza la publicación genérica', () => {
        for (const orden of [[subir[0], tag + '-otra'], [...subir, 'alias'], [subir[0], 'build-panel'],
            [subir[0], tag.toUpperCase()], [...plan, 'extra'], [...retirada, 'extra']]) {
            const { estado, acciones } = ejecutar(orden);
            assert.notEqual(estado, 0);
            assert.doesNotMatch(acciones, /login|docker tag|docker push/);
        }
    });

    test(tag + ' · se detiene antes de autenticarse en ECR si falta alguna garantía', () => {
        for (const caso of ['identidad', 'fuentes', 'prueba', 'enlace', 'distinta', 'mutable',
            'ocupada', 'previa', 'error', 'denegada', 'incompleta']) {
            const { estado, acciones } = ejecutar(subir, caso);
            assert.notEqual(estado, 0, caso);
            assert.doesNotMatch(acciones, /login|docker tag|docker push/, caso);
        }
    });

    test(tag + ' · se comprueba de nuevo la referencia local antes de enviarla', () => {
        const { estado, acciones } = ejecutar(subir, 'cambio');
        assert.notEqual(estado, 0);
        assert.match(acciones, /docker tag/);
        assert.doesNotMatch(acciones, /docker push/);
    });

    test(tag + ' · una imagen remota ajena o compartida impide confirmar publicación y retirada', () => {
        for (const caso of ['ajena', 'compartida']) {
            for (const orden of [subir, retirada]) {
                const { estado, acciones } = ejecutar(orden, caso);
                assert.notEqual(estado, 0, caso);
                assert.match(acciones, /aws ecr describe-images/);
            }
        }
    });

    test(tag + ' · una etiqueta válida de la otra imagen no autoriza publicar su contenido', () => {
        const otra = entregas.find(x => x.tag !== tag);
        const { estado, acciones } = ejecutar([subir[0], otra.tag]);
        assert.notEqual(estado, 0);
        assert.doesNotMatch(acciones, /login|docker tag|docker push/);
    });
}
