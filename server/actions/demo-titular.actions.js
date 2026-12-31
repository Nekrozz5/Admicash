'use server';

import demo from '../repositories/demo-titular.repo.js';

export async function demoTitularAction(datos, ...extra) {
    if (extra.length) return { ok: false, status: 400 };
    return demo.operarDemo(datos);
}
