# vLLM разворот (2/3: оценочная конфигурация под 2 × RTX PRO 6000 96GB Server Edition)

## Замечания касательно роли и железа

- Конфигурация адаптирована под однопроцессорный стоечный GPU-сервер (2U/4U) на базе **2 × NVIDIA RTX PRO 6000 Blackwell 96GB Server Edition** и **1 × AMD EPYC 9004/9005 (SP5)** с **≥512–768 GB DDR5 ECC RAM**.
- Обязательно требует предварительной установки роли `uv` (`/usr/local/bin/uv`), создаёт изолированное окружение `/opt/vllm/venv` и ставит `vllm` / `sglang` с поддержкой ядер Blackwell (`FlashInfer` / `CUTLASS FP8/NVFP4`).
- **Целевой стенд и архитектурные особенности (2 × RTX PRO 6000 Server Edition):**
  - **Память:** **192 GB GDDR7 ECC** (~172 GB доступно под веса и KV-кэш при `gpu_memory_utilization: 0.90`). Модели весом до ~145 GB (`qwen27b`, `qwen235b_thinking`, `qwen122b`, `qwen_coder_next`, `minimax_m25`) помещаются в VRAM целиком; для гигантов свыше 190 GB (`qwen397b`, `qwen_coder_480b`, `qwen4_*`, `deepseek_v4_*`) используется **Host-RAM Offload** (вынос слоёв и Engram-таблиц в 512–768 GB DDR5 ECC хоста по шине PCIe Gen 5.0 x16).
  - **Единый NUMA-узел и чистый `TP=2, PP=1`:** обе карты подключены напрямую к одному сокету AMD EPYC по линиям PCIe Gen 5.0 x16 (128 ГБ/с дуплекс на карту). Отсутствие NVLink на 2 картах практически не снижает скорость, так как синхронизация идёт только между двумя GPU без конвейерных задержек (`PP=1`).
  - **Архитектура Blackwell (`sm_120`):** нативная поддержка **FP8** и **NVFP4** даёт прирост однопоточной скорости на локальных моделях в **1.7–2.0 раза** по сравнению с A100 и полностью снимает проблему deadlock ядра `MarlinExperts` у `MiniMax-M2.5`.
  - **Охлаждение и питание (Server Edition):** пассивные радиаторы, TDP **600 Вт** на карту (1 200 Вт суммарно) — требуется серверный корпус с высоконапорным продувом и БП от 2000 Вт.

---

## Оценочные профили моделей (`vllm_profiles`) — 2026 и прогноз 2027 (Qwen4 / DeepSeek V4)

*Все показатели скорости и вместимости ниже являются расчётными для связки 2 × RTX PRO 6000 Server Edition (`batch_size=1` на поток).*

**Пояснения к метрикам в таблице:**
- **Оценка интеллекта (1–10):** общий относительный балл внутри пула по глубине рассуждений и удержанию сложной логики (с учётом прогноза на 2027 г.).
- **Открытые бенчмарки:** ориентиры по лидербордам (*SWE-bench Verified* / *LiveCodeBench* для кода и *GPQA Diamond* для рассуждений; для моделей 2027 г. — целевой прогноз).
- **Матрица ролей (`+` / `-` и скоринг 0–10):**
  - **Роль: Отчёты / RU** — написание связных отчётных документов в стиле технического писателя на основе кода, БД и Word (`.docx`).
  - **Роль: DevOps / Audit** — решение инженерных задач эксплуатации и безопасности: кластеризация БД, Patroni, балансировка, CORS, Docker/K8s.
  - **Роль: Архитектор** — целостное видение крупного проекта (30k+ строк), поиск узких мест в связях модулей и предложения по редизайну.
  - **Роль: Код (Rust / Python / React / Kotlin / Swift)** — написание конкретных модулей, портирование на Rust, фронтенд и мобильные клиенты.
  - **Роль: Vision** — анализ скриншотов, схем архитектуры и графиков *(только распознавание; `0` — модальность не поддерживается)*.
  - **Роль: Рутина** — быстрые поисковые подсказки по коду, генерация тестов и точечные правки.

| Параметр | 1. **`qwen397b`** *(RAM offload)* | 2. **`qwen27b`** | 3. **`qwen_coder_480b`** *(RAM offload)* | 4. **`glm47`** *(RAM offload)* | 5. **`qwen235b_thinking`** | 6. **`qwen122b`** | 7. **`qwen_coder_next`** | 8. **`qwen4_400b`** *(прогноз 2027)* | 9. **`deepseek_v4_600b`** *(прогноз 2027)* | 10. **`minimax_m25`** *(основной 2026)* | 11. **`qwen4_flagship`** *(прогноз 2027)* | 12. **`deepseek_v4_flagship`** *(прогноз 2027)* |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Модель HF / Семейство** | `Qwen/Qwen3.5-397B-A17B-NVFP4` | `Qwen/Qwen3.5-27B` | `Qwen/Qwen3-Coder-480B-A35B-NVFP4` | `QuantTrio/GLM-4.7-AWQ` *(или NVFP4)* | `QuantTrio/Qwen3-235B-A22B-Thinking-2507-AWQ` | `Qwen/Qwen3.5-122B-A10B-FP8` | `Qwen/Qwen3-Coder-Next-FP8` | *Qwen4-400B-A20B-NVFP4* | *DeepSeek-V4-600B-NVFP4 + Engram* | `nvidia/MiniMax-M2.5-NVFP4` | *Qwen4-750B-A35B-NVFP4* | *DeepSeek-V4-1T-NVFP4 + Engram* |
| **Всего параметров** | **397B** (MoE) | **27B** (Dense) | **480B** (MoE) | **358B** (MoE) | **235B** (MoE) | **122B** (MoE) | **80B** (MoE) | **~400B** (MoE) | **~600B** (MoE + Engram) | **230B** (MoE) | **~750B** (MoE) | **~1000B / 1T** (MoE + Engram) |
| **Активных параметров** | **17B** | **27B** *(100%)* | **35B** | **32B** | **22B** | **10B** | **3B** | **~20B** | **~32B** | **10B** | **~35B** | **~45B** |
| **Интеллект в пуле (1–10)** | **9.6 / 10** | **8.0 / 10** | **9.2 / 10** *(в коде)* | **9.0 / 10** | **8.9 / 10** | **8.4 / 10** | **7.4 / 10** | **9.7 / 10** *(прогноз)* | **9.8 / 10** *(прогноз)* | **9.1 / 10** | **9.9 / 10** *(прогноз)* | **10.0 / 10** *(эталон 2027)* |
| **Открытые бенчмарки** | SWE ~76% · GPQA ~84% | SWE ~72.4% · GPQA ~75% | SWE ~69.6% · LiveCode ~68% | SWE ~73.8% · GPQA ~81% | LiveCode ~74% · GPQA ~81% | SWE ~68% · GPQA ~76% | LiveCode ~62% *(без `<think>`)* | *SWE ~84% · GPQA ~88%* | *SWE ~85% · GPQA ~89%* | SWE ~80.2% · Multi-SWE ~51% | *SWE ~86% · GPQA ~90%* | *SWE ~88% · GPQA ~92%* |
| **Формат / Вес** | NVFP4 (~145 GB VRAM + ~70 GB RAM) | `bfloat16` (~54 GB VRAM) | NVFP4 (~150 GB VRAM + ~110 GB RAM) | AWQ/NVFP4 (~145 GB VRAM + ~50 GB RAM) | AWQ (~128 GB VRAM) | **FP8** (~125 GB VRAM) | **FP8** (~80 GB VRAM) | NVFP4 (~145 GB VRAM + ~75 GB RAM) | NVFP4 (~145 GB VRAM + ~225 GB RAM) | **NVFP4** (~125 GB VRAM) | NVFP4 (~140 GB VRAM + **~280 GB RAM**) | NVFP4 (~145 GB VRAM + **~415 GB RAM**) |
| **Мин. RAM хоста** | ≥256 GB | ≥256 GB | ≥256 GB | ≥256 GB | ≥256 GB | ≥256 GB | ≥256 GB | ≥512 GB | **≥512 GB** DDR5 | ≥256 GB | **≥512 GB** DDR5 | **≥640–768 GB** DDR5 |
| **Параллелизм (2 GPU)** | `TP=2, PP=1` + offload *(PCIe 5.0)* | `TP=1, PP=1, DP=2` *(2 реплики)* | `TP=2, PP=1` + offload *(PCIe 5.0)* | `TP=2, PP=1` + offload *(PCIe 5.0)* | `TP=2, PP=1, DP=1` *(монолит в VRAM)* | `TP=2, PP=1, DP=1` *(монолит в VRAM)* | `TP=2, PP=1, DP=1` *(или `DP=2`)* | `TP=2, PP=1` + offload *(PCIe 5.0)* | `TP=2, PP=1` + offload *(PCIe 5.0)* | `TP=2, PP=1, DP=1` *(монолит в VRAM)* | `TP=2, PP=1` + offload *(PCIe 5.0)* | `TP=2, PP=1` + offload *(PCIe 5.0)* |
| **Контекст / Код** *(без промпта и `<think>`)* | **64K** (~4.5–5k строк, фокус ~8k) | **128K** (~10–11k строк, фокус ~6–7.5k) | **64K** (~4.5–5k строк, фокус ~7k) | **64K** (~4.5–5k строк, фокус ~7k) | **128K** (~10–11k строк, фокус ~8–9k) | **128K** (~10–11k строк, фокус ~6–7k) | **128K–256K** (~11–24k строк, фокус ~4k) | **64K** (~4.5–5k строк, фокус ~9k) | **64K** (~4.5–5k строк, фокус ~9k) | **128K** (~10–11k строк, фокус ~9k) | **64K** (~4.5–5k строк, фокус ~8k) | **64K** (~4.5–5k строк, фокус ~8k) |
| **Запас KV-кэша** | **~27 ГБ** *(1 окно 64K)* | **~118 ГБ сумм.** *(4–5 окон)* | **~22 ГБ** *(1 окно 64K)* | **~27 ГБ** *(1 окно 64K)* | **~44 ГБ** *(1–2 окна 128K)* | **~47 ГБ** *(1–2 окна 128K)* | **~92 ГБ** *(3–4 окна)* | **~27 ГБ** *(1 окно 64K)* | **~27 ГБ** *(1 окно 64K)* | **~47 ГБ** *(1–2 окна 128K)* | **~24 ГБ** *(1 окно 64K)* | **~20 ГБ** *(1 окно 64K)* |
| **Скорость (1 поток)** | **~18–25 tok/s** *(PCIe offload)* | **~70–85 tok/s** *(~150 сумм.)* | **~14–20 tok/s** *(PCIe offload)* | **~20–28 tok/s** *(PCIe offload)* | **~55–70 tok/s** | **~65–80 tok/s** | **~100–120 tok/s** | **~18–24 tok/s** *(PCIe offload)* | **~14–22 tok/s** *(PCIe offload)* | **~58–72 tok/s** | **~11–16 tok/s** *(PCIe 5.0 offload)* | **~9–14 tok/s** *(PCIe 5.0 offload)* |
| **Комфортно пользователей** | **Строго 1 чел.** | **4–6 чел.** | **Строго 1 чел.** | **Строго 1 чел.** | **1–2 чел.** | **1–2 чел.** | **4–6 чел.** | **Строго 1 чел.** | **Строго 1 чел.** | **1–2 чел.** | **Строго 1 чел.** | **Строго 1 чел.** |
| **Роль: Отчёты / RU** | **+ (9.7)** | **+ (8.2)** | **- (6.0)** | **- (7.2)** | **+ (8.8)** | **+ (8.5)** | **- (5.5)** | **+ (9.8)** | **+ (9.7)** | **- (7.0)** | **+ (9.9)** | **+ (9.8)** |
| **Роль: DevOps / Audit** | **+ (9.6)** | **- (6.8)** | **+ (8.8)** | **+ (8.9)** | **+ (8.8)** | **- (7.4)** | **- (6.2)** | **+ (9.8)** | **+ (9.9)** | **+ (9.1)** | **+ (9.9)** | **+ (10.0)** |
| **Роль: Архитектор** | **+ (9.6)** | **- (7.0)** | **+ (9.1)** | **+ (9.0)** | **+ (8.9)** | **- (7.6)** | **- (6.5)** | **+ (9.9)** | **+ (9.9)** | **+ (9.2)** | **+ (10.0)** | **+ (10.0)** |
| **Роль: Код (Rust/Py/React/Kt/Swift)** | **+ (9.3)** | **+ (8.4)** | **+ (9.5)** | **+ (9.2)** | **+ (8.7)** | **+ (8.5)** | **+ (8.3)** | **+ (9.8)** | **+ (9.8)** | **+ (9.5)** | **+ (9.9)** | **+ (10.0)** |
| **Роль: Vision** | **+ (9.0)** | **+ (8.5)** | **- (0)** | **- (0)** | **- (0)** | **+ (8.6)** | **- (0)** | **+ (9.5)** | **+ (9.2)** | **- (0)** | **+ (9.6)** | **+ (9.4)** |
| **Роль: Рутина** | **- (4.5)** *(PCIe offload)* | **+ (9.0)** | **- (4.0)** | **- (5.0)** | **- (6.5)** | **+ (8.8)** | **+ (9.6)** | **- (4.5)** | **- (4.0)** | **+ (8.8)** | **- (4.0)** | **- (3.5)** |
| **Главное назначение** | Тяжёлый аудитор и техпис: идёт на 2 GPU только через вынос ~70 GB в RAM | Плотная модель в чистом `BF16` в 2 реплики (`DP=2`) для команды | Тяжёлый кодер: идёт через вынос ~110 GB в RAM хоста (медленнее A100) | Агентский кодер: требует частичного выноса ~50 GB в RAM | Reasoning-универсал: целиком в 192 GB VRAM на высокой скорости | Основной универсал для отчётов на русском и Vision в нативном **FP8** | Сверхбыстрый кодер в **FP8** для тестов, рутины и подсказок | Базовый флагман 2027 г.: работает через вынос ~75 GB слоёв в RAM EPYC | Средний разум 2027 г.: работает через вынос ~225 GB в RAM EPYC | Главный рабочий конь 2026: агентский код, Rust/Python и рефакторинг | Тяжёлый флагман 2027 (750B): вынос ~280 GB в RAM, только фоновый аудит | Эталон 2027 (1T): требует ≥640 GB RAM, ночной аудит через PCIe 5.0 |

### Главный вывод по 2 × RTX PRO 6000 Server Edition (192 GB VRAM)

• Где 192 GB VRAM раскрывается полностью: модели до 145 GB (minimax_m25, qwen122b в FP8, qwen235b_thinking, qwen27b, qwen_coder_next) помещаются в видеопамять целиком и работают на скорости 55–120 tok/s.
• Потолок на гигантах (400B–1T, Qwen4 / DeepSeek V4): при наличии ≥640–768 GB DDR5 ECC на AMD EPYC две карты технически способны запустить даже qwen4_flagship (750B) и deepseek_v4_flagship (1T), но из-за выноса 280–415 GB весов в ОЗУ и удвоенной полосы PCIe 5.0 (против 4 карт) скорость падает до 9–16 tok/s, а контекст ужимается до 64K строго под одного пользователя.


---

## Команды разливки по моделям (2 × RTX PRO 6000 Server Edition)

### Первичная установка (драйверы R595+, venv с поддержкой Blackwell `sm_120`, скачивание дефолтной модели и запуск)
```bash
ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml --tags vllm
```

### Переключение на конкретную модель (`configure` + `run`)

* **1. Qwen3.5 397B NVFP4 (`qwen397b` — тяжёлый аудитор и техпис, запуск с выносом ~70 GB слоёв в RAM EPYC):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen397b" --tags vllm_configure,vllm_run
  ```

* **2. Qwen3.5 27B Dense (`qwen27b` — чистый `BF16` в 2 репликах `TP=1, DP=2` для командной работы):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen27b" --tags vllm_configure,vllm_run
  ```

* **3. Qwen3-Coder 480B NVFP4 (`qwen_coder_480b` — тяжёлый кодер, запуск с выносом ~110 GB в RAM хоста):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen_coder_480b" --tags vllm_configure,vllm_run
  ```

* **4. GLM-4.7 358B (`glm47` — агентский кодер с частичным выносом ~50 GB в RAM хоста):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=glm47" --tags vllm_configure,vllm_run
  ```

* **5. Qwen3 235B Thinking (`qwen235b_thinking` — reasoning-универсал, целиком в 192 GB VRAM на высокой скорости):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen235b_thinking" --tags vllm_configure,vllm_run
  ```

* **6. Qwen3.5 122B FP8 (`qwen122b` — основной универсал в нативном FP8 для отчётов на русском и Vision):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen122b" --tags vllm_configure,vllm_run
  ```

* **7. Qwen3 Coder Next FP8 (`qwen_coder_next` — сверхбыстрый кодер в FP8 на 100–120 tok/s для рутины):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen_coder_next" --tags vllm_configure,vllm_run
  ```

* **8. Qwen4 400B NVFP4 (`qwen4_400b` — базовый флагман 2027 г., вынос ~75 GB слоёв в RAM EPYC):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen4_400b" --tags vllm_configure,vllm_run
  ```

* **9. DeepSeek V4 600B (`deepseek_v4_600b` — средний разум 2027 г., вынос ~225 GB таблиц/слоёв в ≥512 GB RAM):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=deepseek_v4_600b" --tags vllm_configure,vllm_run
  ```

* **10. MiniMax M2.5 NVFP4 (`minimax_m25` — основной рабочий конь 2026: агентский код и рефакторинг целиком в VRAM):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=minimax_m25" --tags vllm_configure,vllm_run
  ```

* **11. Qwen4 Flagship 750B (`qwen4_flagship` — тяжёлый флагман 2027 г., вынос ~280 GB экспертов в ≥512 GB RAM):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=qwen4_flagship" --tags vllm_configure,vllm_run
  ```

* **12. DeepSeek V4 Flagship 1T (`deepseek_v4_flagship` — эталон 2027 г., вынос ~415 GB в ≥640–768 GB RAM):**
  ```bash
  ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=deepseek_v4_flagship" --tags vllm_configure,vllm_run
  ```

> **Совет для уже скачанных моделей:** если веса нужного профиля уже лежат в `/usr/share/vllm/.cache/huggingface`, добавьте `vllm_offline_mode=true`, чтобы пропустить обращение к Hugging Face:
> ```bash
> ansible-playbook -l blackwell-2gpu playbooks/infra/setup.yaml -e "vllm_active_profile=minimax_m25 vllm_offline_mode=true" --tags vllm_configure,vllm_run
> ```

### Управляющие флаги (`-e`)
- `vllm_active_profile=<имя>` — выбор профиля из `defaults/main.yml`
- `vllm_offline_mode=true` — запрет на скачивание с HF при запуске `vllm_run`
- `vllm_apt_upgrade=true` — разрешить `apt dist-upgrade` и перезагрузку сервера при обновлении драйверов (по умолчанию `false`)

---

## Сетевая схема и доступ

- **vLLM** слушает только локальный интерфейс `127.0.0.1:8000`
- **Nginx** висит на порту `80` (`nginx_proxy_port`), проксирует запросы в vLLM и проверяет заголовок `Authorization: Bearer <vllm_security_token>`
- Опционально доступ можно зажать по IP через список `vllm_allowed_ips` (например, `["10.0.0.0/8"]`)

---

## Полезные сниппеты (2 × Server Edition 600W + EPYC Offload)

```bash
# консольный борд загруженности GPU, температур и энергопотребления
uvx nvitop

# контроль температур пассивных радиаторов и питания (лимит 600 Вт на карту, 1200 Вт суммарно)
nvidia-smi --query-gpu=index,name,temperature.gpu,power.draw,clocks.sm,memory.used --format=csv

# проверка скорости шины PCIe Gen 5.0 x16 (критично при CPU-offload, должно быть 32.0 GT/s, Width x16)
nvidia-smi --query-gpu=index,pcie.link.gen.current,pcie.link.width.current --format=csv

# контроль расхода оперативной памяти хоста (≥512–768 GB DDR5 ECC) и единого NUMA-узла AMD EPYC
free -h && numactl --hardware

# живой лог загрузки модели и проверки ядер Blackwell (FlashInfer / CUTLASS)
sudo journalctl -u vllm -f

# расклад по весам и K/V кешу после запуска vLLM
sudo journalctl -u vllm | grep -E "Loading weights|Model loading|KV cache|concurrency"

# живые метрики курлом (скорость генерации и заполнение KV-кэша)
curl -s http://localhost:8000/metrics | grep -E "^vllm:(num_requests|gpu_cache_usage|generation_tokens)"

# проверка внешнего API через Nginx с токеном
curl -s http://localhost/v1/models -H "Authorization: Bearer <vllm_security_token>" | jq .
```

