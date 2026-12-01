# Стенды vLLM для бенчмарков

В каждой папке лежат свой playbook, роль Ansible, пример inventory и конфиг OpenCode 2.x. Общая роль в `_shared` запускает vLLM, Prometheus и Grafana через Docker Compose. Для всех трёх стендов выбран один профиль по умолчанию, чтобы прогонять одинаковые задачи. [Набор задач для бенчмарка](../docs/benchmarks/agent-workload-scenarios.md)

| Стенд | Локальный порт vLLM | Локальный порт Grafana |
| --- | ---: | ---: |
| [2× RTX PRO 6000 96 GB](2x-pro6000-96gb/site.yml) | 18002 | 13002 |
| [4× RTX PRO 6000D 84 GB](4x-pro6000d-84gb/site.yml) | 18004 | 13004 |
| [4× RTX PRO 6000 96 GB](4x-pro6000-96gb/site.yml) | 18006 | 13006 |

## Профили моделей

| `vllm_active_profile` | Чекпойнт | Веса на диске, GiB | Стенды |
| --- | --- | ---: | --- |
| `qwen122b-fp8` | [Qwen3.5-122B-A10B FP8](https://huggingface.co/Qwen/Qwen3.5-122B-A10B-FP8) | 118,4 | Все, по умолчанию |
| `qwen-coder-next-fp8` | [Qwen3-Coder-Next FP8](https://huggingface.co/Qwen/Qwen3-Coder-Next-FP8) | 74,8 | Все |
| `qwen397b-nvfp4` | [Qwen3.5-397B-A17B NVFP4](https://huggingface.co/nvidia/Qwen3.5-397B-A17B-NVFP4) | 233,9 | Оба 4-GPU |
| `qwen-coder-480b-nvfp4` | [Qwen3-Coder-480B-A35B NVFP4](https://huggingface.co/nvidia/Qwen3-Coder-480B-A35B-Instruct-NVFP4) | 254,1 | Оба 4-GPU |

Образы vLLM 0.33.0, Prometheus 3.16.0 и Grafana 13.3.2 закреплены по digest, чекпойнты по ревизии. Каждый стенд обслуживает один активный профиль через `TP=2` или `TP=4`. У профилей текстовый вход и **32 768 токенов суммарно на вход и генерацию**. В OpenCode на генерацию выделено до 4 096 токенов. По умолчанию включены FP8 KV-кэш и кэширование префикса, выгрузка весов в ОЗУ отключена. [Параметры vLLM](https://docs.vllm.ai/en/v0.33.0/cli/serve/)

Размеры в таблице взяты из индексов весов. Реальный расход VRAM включает рабочие буферы, KV-кэш и накладные расходы движка. При запуске Ansible сверяет карты, затем ждёт запуска движка и проверяет через `/v1/models` активный профиль и окно 32 768. Лимиты планировщика одинаковы на всех стендах — четыре активных запроса и 4 096 токенов на батч с chunked prefill. Доступную конкурентность на полном окне покажет нагрузочный прогон. Чтобы измерить обработку без повторного использования префикса, задайте `-e '{"vllm_prefix_caching": false}'`.

## Развёртывание

На управляющей машине нужен Ansible. На сервере нужны SSH с `sudo`, рабочий драйвер NVIDIA, совместимый с CUDA 13.0.3, Docker Engine с NVIDIA Container Toolkit и Docker Compose с поддержкой `env_file.format: raw` (2.30+). Укажите диск с запасом под нужные чекпойнты через `vllm_hf_cache_dir`, если для кэша используется отдельный том. [GPU в Docker Compose](https://docs.docker.com/compose/how-tos/gpu-support/) · [Совместимость CUDA и драйвера](https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html)

Задайте в окружении Ansible `VLLM_API_KEY` и `GRAFANA_ADMIN_PASSWORD`. В OpenCode используется тот же ключ `VLLM_API_KEY`, а пароль администратора Grafana задаётся при первом запуске её тома. При необходимости задайте `HF_TOKEN` для скачивания. Файлы с этими значениями Ansible создаёт только на сервере с правами `0600`.

Пример для 4× RTX PRO 6000D из корня репозитория.

```bash
cd configs/4x-pro6000d-84gb
cp inventory.example.yml inventory.yml
# Указать IP и пользователя SSH в inventory.yml.
ansible-playbook -i inventory.yml site.yml
```

Чтобы сменить модель на том же хосте, запустите тот же playbook с другим профилем. Docker Compose пересоздаст сервис vLLM с новыми параметрами. Скачанные веса сохраняются в кэше, а данные Prometheus и Grafana — в отдельных томах.

```bash
ansible-playbook -i inventory.yml site.yml -e vllm_active_profile=qwen397b-nvfp4
```

Для уже скачанного профиля можно добавить `-e '{"vllm_offline_mode": true}'`. Сообщения о загруженной модели и фактическом размере KV-кэша доступны в `sudo docker compose --project-directory /opt/vllm-benchmark logs vllm` на сервере.

## Подключение и переключение OpenCode

Порты API и Grafana по умолчанию опубликованы на loopback сервера. Откройте отдельный SSH-туннель на каждый стенд, который будете использовать. Для 4×84 пример выглядит так.

```bash
ssh -NT -o ExitOnForwardFailure=yes \
  -L 18004:127.0.0.1:8000 -L 13004:127.0.0.1:3000 ubuntu@HOST
```

Из корня репозитория запустите OpenCode с файлом нужного стенда. Для переключения подставьте другое имя папки. В OpenCode выберите через `/models` профиль, активный на сервере.

```bash
OPENCODE_CONFIG="$PWD/configs/4x-pro6000d-84gb/opencode.jsonc" \
  opencode --standalone /path/to/benchmark/project
```

## Метрики

Prometheus опрашивает `/metrics` vLLM каждые 5 секунд и хранит данные 14 дней. В Grafana откройте дашборд **Бенчмарки vLLM** через локальный порт из таблицы. На панели видны TTFT, интервал между токенами, задержка запроса и отдельных фаз, токены в секунду, очередь, заполнение KV-кэша и попадания в кэш префикса. Метрики движка дополняют клиентский замер полного агентского сценария с вызовами инструментов. [Метрики vLLM 0.33.0](https://docs.vllm.ai/en/v0.33.0/usage/metrics/) · [Исходный дашборд](_shared/roles/vllm_benchmark/files/grafana/json/vllm.json)

## Пилот с окном 262 144

При запуске playbook из каталога стенда добавьте `-e @../context-262144.yml`. В файле параметров задан целочисленный `vllm_benchmark_context`. Роль передаёт его движку и сверяет значение с объявленным окном активной модели. Клиент бенчмарка с `--window 262144` выставляет соответствующий лимит в конфигурации OpenCode. Обе матрицы нагрузок и команды запуска приведены в [руководстве по бенчмаркам VUI](../benchmarks/README.md).
