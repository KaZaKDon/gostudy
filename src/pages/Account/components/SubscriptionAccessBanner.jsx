import { useEffect, useState } from 'react';
import { API } from '../../../api/api.js';
import { apiRequest } from '../../../api/apiRequest.js';
import './SubscriptionAccessBanner.css';

const date = (value) => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });

export function SubscriptionAccessBanner({ onOpenSection, activeSection }) {
    const [access, setAccess] = useState(null);
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        let pending = false;
        async function refresh() {
            if (pending || controller.signal.aborted) return;
            pending = true;
            try {
                const result = await apiRequest(API.subscriptionAccess, { signal: controller.signal });
                if (!controller.signal.aborted) { setAccess(result.data); setError(''); }
            } catch (err) {
                if (!controller.signal.aborted) setError(err.message);
            } finally { pending = false; }
        }
        refresh();
        const interval = setInterval(refresh, 60_000);
        window.addEventListener('focus', refresh);
        return () => { controller.abort(); clearInterval(interval); window.removeEventListener('focus', refresh); };
    }, [retry, activeSection]);

    if (error) return <aside className="subscription-access" role="status">
        <p>Не удалось проверить доступ: {error}</p>
        <button type="button" onClick={() => setRetry((n) => n + 1)}>Повторить проверку</button>
    </aside>;
    if (!access?.enforced) return null;
    const expired = access.state === 'expired';
    const title = expired ? 'Доступ к работе завершён'
        : access.state === 'paid' ? 'Подписка активна'
            : access.state === 'transition' ? 'Переход на подписку: 7 дней'
                : 'Пробный доступ: 7 дней';
    return <aside className={`subscription-access${expired || access.over_limit ? ' subscription-access--attention' : ''}`} aria-label="Доступ GoStudy">
        <div>
            <strong>{title}</strong>
            <p>{expired ? 'Для новых занятий, заданий и сообщений оплатите подписку. История, файлы и настройки доступны.'
                : <>До {date(access.ends_at)} МСК. Активных учеников: {access.active_students} из {access.students_limit}.</>}</p>
            {access.over_limit && !expired && <p>Превышен лимит учеников. Для продолжения работы переведите лишних учеников в архив.
                Один ученик учитывается один раз по всем предметам.</p>}
            {(access.state === 'trial' || access.state === 'transition') && <p>При оплате сразу начнётся оплаченный период на 30 дней. Автосписаний нет.</p>}
        </div>
        {activeSection !== 'payments' && <button type="button" onClick={() => onOpenSection('payments')}>Подписка</button>}
        {access.over_limit && activeSection !== 'students' && <button type="button" onClick={() => onOpenSection('students')}>Мои ученики</button>}
    </aside>;
}
