'use strict';

// El plazo de la sesión de prueba es independiente de la antigüedad del dato.
const ventanaMs = 30 * 60_000;
const rtoMs = 15 * 60_000;

function objetivos(rpoMinutos = 30) {
    if (rpoMinutos !== 30 && rpoMinutos !== 5) throw new Error('Objetivo de recuperación desconocido.');
    return {
        rpoMinutos, limiteMs: rpoMinutos * 60_000, rtoMs,
        avisoMs: rpoMinutos === 30 ? 25 * 60_000 : 240_000,
        paradaMs: rpoMinutos === 30 ? 29 * 60_000 : 290_000
    };
}

module.exports = { objetivos, ventanaMs };
