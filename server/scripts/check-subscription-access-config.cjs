/* Read-only config validation. Never prints DB URLs, passwords or tokens. */
const { readFileSync } = require('node:fs');
const { parse } = require('dotenv');
const { validateEnvironment } = require('../dist/config/validate-environment');
const { liveCredentials } = require('../dist/modules/subscriptions/robokassa-live-settings');

try {
    if (process.argv.length !== 3) throw new Error('Укажите путь к файлу окружения API');
    const environment = parse(readFileSync(process.argv[2], 'utf8'));
    validateEnvironment(environment);
    if (environment.SUBSCRIPTION_ACCESS_ENABLED === 'true') {
        liveCredentials({ get: (key, fallback) => environment[key] ?? fallback });
        console.log('Настройки доступа: OK. Общая оплата и обработка чеков включены. Боевые пароли заданы и разделены.');
        console.log(`Постоянная дата запуска: ${environment.SUBSCRIPTION_ACCESS_STARTED_AT}`);
    } else {
        console.log('Настройки: OK. Обязательная подписка выключена; установка кода сама её не включает.');
    }
} catch (error) { console.error(error.message); process.exitCode = 1; }
