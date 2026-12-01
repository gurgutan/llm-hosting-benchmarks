#!/bin/zsh

vllm_inventory_limit="${VLLM_INVENTORY_LIMIT:-a100_vllm}"

#  первичная
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen_coder_480b"   --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen397b"          --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen235b_thinking" --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=glm47"             --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen122b"          --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen27b"           --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen_coder_next"   --tags vllm_configure,vllm_run

# переключение - модели уже скачаны
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen_coder_480b vllm_offline_mode=true"    --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen397b vllm_offline_mode=true"           --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen235b_thinking vllm_offline_mode=true"  --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=glm47 vllm_offline_mode=true"              --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen122b vllm_offline_mode=true"           --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen27b vllm_offline_mode=true"            --tags vllm_configure,vllm_run
ansible-playbook -l "$vllm_inventory_limit" playbooks/infra/setup.yaml -e "vllm_active_profile=qwen_coder_next vllm_offline_mode=true"    --tags vllm_configure,vllm_run
