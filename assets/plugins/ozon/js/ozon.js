class OzonPvzMap {
    /**
     * @param {string} containerId - ID HTML-элемента для карты
     * @param {string} cityName - Название города для начального центрирования
     */
    constructor(containerId, cityName) {
        this.containerId = containerId;
        this.cityName = cityName;
        this.sidebarSelector = null;
        this.map = null;
        this.clusterer = null;
        this.prevBounds = null; // { current, prev }
        this.isFetching = false;
        this.pendingBounds = null;
        this.activeAbortController = null;
        this.fetchTimeout = 5000; // таймаут одного запроса (мс)
        this.boundsChangeThreshold = 0.01; // градусов (~1 км)

        // Кэш всех загруженных точек: ключ → { id, coords }
        this.allPointsMap = new Map();
        this.sidebar = null;
        this.activePointId = null;

        this.init();
    }

    init() {
        ymaps.ready(() => {
            this.map = new ymaps.Map(this.containerId, {
                center: [55.76, 37.64],
                zoom: 10,
            });
            this.map.controls.add('searchControl');

            // Один экземпляр кластеризатора на всё время
            this.clusterer = new ymaps.Clusterer({
                preset: 'islands#invertedVioletClusterIcons',
                clusterDisableClickZoom: false,
                clusterBalloonContentLayout: 'cluster#balloonCarousel',
            });
            this.map.geoObjects.add(this.clusterer);

            // Боковая панель
            if (this.sidebarSelector) {
                this.sidebar = document.querySelector(this.sidebarSelector);
                if (!this.sidebar) console.warn('Боковая панель не найдена:', this.sidebarSelector);
            } else {
                const mapContainer = document.getElementById(this.containerId);
                if (mapContainer) {
                    // Убедимся, что контейнер имеет position: relative
                    if (window.getComputedStyle(mapContainer).position === 'static') {
                        mapContainer.style.position = 'relative';
                    }
                    this.sidebar = document.createElement('div');
                    this.sidebar.className = 'ozon-sidebar';
                    this.sidebar.innerHTML = '<span class="ozon-sidebar-close" style="position:absolute; top:5px; right:10px; cursor:pointer; font-size:20px;">&times;</span>';
                    this.sidebar.style.cssText = `
            display: none;
            position: absolute;
            top: 10px;
            right: 10px;
            width: 320px;
            max-height: 80%;
            overflow-y: auto;
            background: white;
            padding: 15px;
            box-shadow: 0 0 10px rgba(0,0,0,0.3);
            z-index: 1000;
            border-radius: 4px;
          `;
                    mapContainer.appendChild(this.sidebar);
                    // Обработчик закрытия
                    this.sidebar.querySelector('.ozon-sidebar-close').addEventListener('click', () => {
                        this.sidebar.style.display = 'none';
                    });
                }
            }

            // Геокодируем город
            ymaps.geocode(this.cityName, { results: 1 }).then((res) => {
                const geoObject = res.geoObjects.get(0);
                if (!geoObject) {
                    console.error('Город не найден');
                    return;
                }
                this.map.setCenter(geoObject.geometry.getCoordinates(), 12);

                this.map.events.add('boundschange', this.onBoundsChange.bind(this));

                // Немедленная загрузка для стартовой области
                setTimeout(() => {
                    const bounds = this.getRequestBounds();
                    if (bounds) {
                        this.pendingBounds = bounds;
                        this.loadPendingBounds();
                    }
                }, 300);
            });
        });
    }

    /** Возвращает координаты текущего видимого прямоугольника */
    getRequestBounds() {
        const bounds = this.map.getBounds();
        if (!bounds) return null;
        const [sw, ne] = bounds;
        return {
            currentTopRightPoint: [ne[1], ne[0]],
            currentBottomLeftPoint: [sw[1], sw[0]],
        };
    }

    /** Обработчик изменения границ карты (с фильтрацией мелких сдвигов) */
    onBoundsChange() {
        const current = this.getRequestBounds();
        if (!current) return;

        // Фильтруем микро-изменения
        if (this.prevBounds) {
            const prev = this.prevBounds.current;
            const dLng = Math.abs(current.currentTopRightPoint[0] - prev.currentTopRightPoint[0]);
            const dLat = Math.abs(current.currentTopRightPoint[1] - prev.currentTopRightPoint[1]);
            if (dLng < this.boundsChangeThreshold && dLat < this.boundsChangeThreshold) {
                return;
            }
        }

        this.pendingBounds = current;

        // Отменяем текущую загрузку, если она идёт
        if (this.activeAbortController) {
            this.activeAbortController.abort();
            this.activeAbortController = null;
        }
        if (!this.isFetching) {
            this.loadPendingBounds();
        }
    }

    /** Запускает загрузку для ожидающих границ, если они есть */
    async loadPendingBounds() {
        if (!this.pendingBounds || this.isFetching) return;
        this.isFetching = true;
        const boundsToLoad = this.pendingBounds;
        this.pendingBounds = null;

        this.activeAbortController = new AbortController();
        const signal = this.activeAbortController.signal;

        try {
            await this.fetchPointsForBounds(boundsToLoad, signal);
        } finally {
            this.isFetching = false;
            this.activeAbortController = null;
            // Если за время загрузки появились новые границы — запускаем их
            if (this.pendingBounds) {
                this.loadPendingBounds();
            }
        }
    }

    /** Загружает точки для конкретных границ с пагинацией и защитой от зависаний */
    async fetchPointsForBounds(bounds, signal) {
        const current = bounds;
        // Если предыдущих границ нет (первый запуск) — даём фиктивный prev, чтобы получить все точки
        const prev = this.prevBounds
            ? this.prevBounds.current
            : { currentTopRightPoint: [0, 0], currentBottomLeftPoint: [0, 0] };
        this.prevBounds = { current, prev };


            if (signal.aborted) {
                console.log('Запрос отменён (смена границ)');
                return;
            }

            const timeoutController = new AbortController();
            const timeoutId = setTimeout(() => timeoutController.abort(), this.fetchTimeout);

            const onExternalAbort = () => {
                timeoutController.abort();
                clearTimeout(timeoutId);
            };
            signal.addEventListener('abort', onExternalAbort, { once: true });

            try {
                const response = await fetch('/commerce/delivery/ozon/map', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        viewport: {
                            left_bottom: {
                                lat: current.currentBottomLeftPoint[1],
                                lon: current.currentBottomLeftPoint[0],
                            },
                            right_top: {
                                lat: current.currentTopRightPoint[1],
                                lon: current.currentTopRightPoint[0],
                            },
                        },
                   }),
                    signal: timeoutController.signal,
                });

                clearTimeout(timeoutId);
                signal.removeEventListener('abort', onExternalAbort);

                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();

                if (data.data && Array.isArray(data.data)) {
                    this.processNewPoints(data.data);
                }
            } catch (err) {
                clearTimeout(timeoutId);
                signal.removeEventListener('abort', onExternalAbort);

                if (signal.aborted || timeoutController.signal.aborted) {
                    console.log('Запрос прерван (таймаут или смена области)');
                    return;
                }
            }
    }

    /** Добавляет в кэш и на карту только новые точки */
    processNewPoints(items) {
        const newPlacemarks = [];
        // Вспомогательный Map для подсчёта дубликатов координат
        const coordCounter = new Map(); // ключ: "lat,lng" -> количество уже добавленных

        for (const item of items) {
            if (!item.lat || !item.long) continue;
            const lng = parseFloat(item.long);
            const lat = parseFloat(item.lat);
            if (typeof lng !== 'number' || typeof lat !== 'number' || isNaN(lng) || isNaN(lat)) continue;

            const key = item.map_point_id != null ? String(item.map_point_id) : `${lng}_${lat}_${item.map_point_id || ''}`;
            if (this.allPointsMap.has(key)) continue;

            // Проверяем, есть ли уже точки с такими координатами
            const coordKey = `${lat.toFixed(6)},${lng.toFixed(6)}`;
            const count = coordCounter.get(coordKey) || 0;

            let finalLat = lat;
            let finalLng = lng;

            if (count > 0) {
                // Добавляем микро-смещение: случайное в пределах ~0.0001 градуса
                const offsetLat = (Math.random() - 0.5) * 0.0002; // ±0.0001
                const offsetLng = (Math.random() - 0.5) * 0.0002;
                finalLat = lat + offsetLat;
                finalLng = lng + offsetLng;
            }

            coordCounter.set(coordKey, count + 1);

            const coords = [finalLat, finalLng];
            this.allPointsMap.set(key, { id: key, coords });

            const placemark = new ymaps.Placemark(coords, {}, {});
            const data = JSON.parse(item.data);
            placemark.properties.set('pointData', data);
            placemark.events.add('click', () => this.onPointClick(data));
            newPlacemarks.push(placemark);
        }

        if (newPlacemarks.length > 0) {
            this.clusterer.add(newPlacemarks);
        }
    }

    /** Обработчик клика по метке — загружает детали и показывает панель */
    async onPointClick(point) {
        // Если панель уже открыта для этой же точки — просто показываем её (вдруг закрыли)
        if (this.activePointId === point.delivery_point_id && this.sidebar && this.sidebar.style.display === 'none') {
            this.sidebar.style.display = 'block';
            return;
        }

       this.showSidebar(point);
    }

    /** Заполняет боковую панель данными (новый формат API) */
    showSidebar(data) {
        if (!this.sidebar) return;

        // Новый формат ответа:
        // { delivery_point_id, name, delivery_point_number, type, full_address,
        //   coordinates, schedule, is_active, storage_period_days,
        //   fitting_rooms_count, is_bulky, restrictions }
        const name = data.name || 'Пункт Ozon';
        const address = data.full_address || 'Адрес не указан';
        const pointId = data.delivery_point_id != null ? String(data.delivery_point_id) : '';
        const pointNumber = data.delivery_point_number || '';
        const schedule = data.schedule || [];
        const isActive = data.is_active !== false;
        const storagePeriod = data.storage_period_days;
        const fittingRooms = data.fitting_rooms_count;
        const isBulky = data.is_bulky === true;

        // Расписание
        const scheduleRows = this.formatWorkingHours(schedule);
        const tableRows = scheduleRows
            .map(row => `<tr><td class="day">${row[0]}</td><td class="time">${row[1]}</td></tr>`)
            .join('');

        // Дополнительные сведения
        let extraHtml = '';
        if (storagePeriod != null) {
            extraHtml += `<p><strong>Срок хранения:</strong> ${storagePeriod} дн.</p>`;
        }
        if (fittingRooms != null) {
            extraHtml += `<p><strong>Примерочных:</strong> ${fittingRooms}</p>`;
        }
        if (isBulky) {
            extraHtml += `<p><strong>Крупногабаритный груз:</strong> да</p>`;
        }
        if (!isActive) {
            extraHtml += `<p style="color:#c00;"><strong>Пункт временно неактивен</strong></p>`;
        }

        const title = pointNumber ? `${name} ${pointNumber}` : name;

        const html = `
        <span class="ozon-sidebar-close" style="position:absolute; top:5px; right:10px; cursor:pointer; font-size:20px;">&times;</span>
        <h3 style="margin-top:0;">${title}</h3>
        <p><strong>Адрес:</strong> ${address}</p>
        ${extraHtml}
        <div class="ozon-worktime">
            <strong>Время работы:</strong>
            <table class="worktime-table" style="border-collapse: collapse; width: 100%; margin-top: 5px;">
                ${tableRows}
            </table>
        </div>
        <button type="button" class="btn ozon-select-btn"
                data-point-id="${pointId}"
                data-point-number="${pointNumber}"
                style="margin-top: 10px;">Заберу здесь</button>
    `;

        this.sidebar.innerHTML = html;
        this.sidebar.style.display = 'block';

        // Закрытие по крестику
        const closeBtn = this.sidebar.querySelector('.ozon-sidebar-close');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                this.sidebar.style.display = 'none';
            });
        }

        // Обработчик кнопки "Заберу здесь"
        const btn = this.sidebar.querySelector('.ozon-select-btn');
        if (btn) {
            btn.addEventListener('click', async (e) => {
                const id = btn.getAttribute('data-point-id');
                if (!id) return;

                btn.disabled = true;
                btn.textContent = 'Обрабатывается...';

                const form = e.target.closest('form');
                const phoneInput = form ? form.querySelector('input[name="phone"]') : null;
                const phone = phoneInput ? phoneInput.value.trim() : '';
                const phoneMask = /^\+7\(\d{3}\)\d{3}-\d{2}-\d{2}$/;
                console.log(phoneMask.test(phone));
                if (!phone || !phoneMask.test(phone)) {
                    alert('Введите номер телефона!');
                    btn.disabled = false;
                    btn.textContent = 'Заберу здесь';
                    return;
                }

                try {
                    const response = await fetch('/commerce/delivery/ozon/select', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            id: id,
                            phone: phone,
                        }),
                    });

                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const result = await response.json();

                    if (result.status === true) {
                        const event = new CustomEvent('ozonPointSelected', {
                            detail: {
                                id: id,
                                index: pointNumber,
                                address: address,
                                response: result,
                                ...data,
                            },
                        });
                        document.dispatchEvent(event);
                        this.sidebar.style.display = 'none';
                    } else {
                        alert('Не удалось выбрать ПВЗ. Попробуйте позже.');
                        btn.disabled = false;
                        btn.textContent = 'Заберу здесь';
                    }
                } catch (err) {
                    console.error('Ошибка при выборе ПВЗ:', err);
                    alert('Произошла ошибка. Попробуйте ещё раз.');
                    btn.disabled = false;
                    btn.textContent = 'Заберу здесь';
                }
            });
        }
    }

    /** Форматирует schedule в массив [день недели, время] с группировкой по дням */
    formatWorkingHours(schedule) {
        if (!schedule || schedule.length === 0) {
            return [['Нет данных', '']];
        }

        const fullDaysMap = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];

        // Даты вида "2026-10-21" трактуем как локальные, чтобы не смещать день недели в отрицательных TZ
        const parseDate = (str) => {
            if (str instanceof Date) return str;
            if (typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str)) {
                return new Date(str + 'T00:00:00');
            }
            return new Date(str);
        };

        // Группировка по дню недели
        const groups = new Map(); // dayOfWeek -> { times: Set, items: [{ date, timeStr }] }

        for (const item of schedule) {
            const date = parseDate(item.date);
            if (isNaN(date.getTime())) continue;
            const dayOfWeek = date.getDay();
            const timeStr = this.formatTimeFromPeriods(item.periods);
            if (!groups.has(dayOfWeek)) {
                groups.set(dayOfWeek, { times: new Set(), items: [] });
            }
            const group = groups.get(dayOfWeek);
            group.times.add(timeStr);
            group.items.push({ date, timeStr });
        }

        const rows = [];
        // Сортируем дни: Пн(1)..Вс(0) как 7
        const sortedDays = Array.from(groups.keys()).sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));

        for (const dayOfWeek of sortedDays) {
            const group = groups.get(dayOfWeek);
            const times = Array.from(group.times);
            if (times.length === 1) {
                // Все даты этого дня недели с одинаковым временем — одна строка
                rows.push([fullDaysMap[dayOfWeek], times[0]]);
            } else {
                // Разное время — показываем каждую дату отдельно
                const sortedItems = group.items.sort((a, b) => a.date - b.date);
                for (const { date, timeStr } of sortedItems) {
                    const dayName = fullDaysMap[dayOfWeek] + ' ' +
                        date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'numeric' });
                    rows.push([dayName, timeStr]);
                }
            }
        }

        return rows;
    }

    /** Преобразует массив периодов (from_local/to_local) в строку времени */
    formatTimeFromPeriods(periods) {
        if (!periods || periods.length === 0) return 'Выходной';
        const parts = [];
        for (const period of periods) {
            const from = period.from_local;
            const to = period.to_local;
            if (!from || !to) continue;
            // "09:00:00" -> "09:00"
            parts.push(`${from.slice(0, 5)} – ${to.slice(0, 5)}`);
        }
        return parts.length ? parts.join(', ') : 'Выходной';
    }

    /** Полный сброс (при смене города, например) */
    resetPoints() {
        this.allPointsMap.clear();
        this.clusterer.removeAll();
        if (this.sidebar) {
            this.sidebar.innerHTML = '';
            this.sidebar.style.display = 'none';
        }
    }
}
