#!/bin/bash
#SBATCH --job-name=rm9-audit-full
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=2
#SBATCH --mem=8gb
#SBATCH --time=08:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/rm9-full-01/logs/%x-%j.log
set -eo pipefail
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cd /blue/dream_team/juancavallin/momentum/research-python-rm9
export NUMBA_CACHE_DIR=/tmp/$USER-numba; mkdir -p "$NUMBA_CACHE_DIR"
unset ALPACA_DATA_KEY ALPACA_DATA_SECRET
exec python -u scripts/momentum/rm9.py audit-data --mode full --deep \
  --root /blue/dream_team/juancavallin/momentum/rm9-full-01 \
  --archive /blue/dream_team/juancavallin/momentum/rm9-full-data
