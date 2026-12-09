#!/bin/bash
#SBATCH --job-name=memmap-test
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=1
#SBATCH --mem=8gb
#SBATCH --time=00:30:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
set -o pipefail
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cat > /tmp/$USER-memmap.py <<'PY'
import sys, numpy as np, os
d = sys.argv[1]; os.makedirs(d, exist_ok=True)
p = os.path.join(d, "t.npy")
a = np.lib.format.open_memmap(p, mode="w+", dtype=np.float32, shape=(1000, 2_000_000))  # 8 GB
for i in range(0, 1000, 50):
    a[i:i+50] = i
a.flush(); del a
b = np.load(p, mmap_mode="r")
s = 0.0
for i in range(0, 1000, 50):
    s += float(np.asarray(b[i:i+50]).sum())
print("OK", d, s)
PY
for D in /tmp/$USER-mm-local /blue/dream_team/juancavallin/momentum/mm-blue; do
  echo "== $D"; python /tmp/$USER-memmap.py "$D"; echo "exit=$?"; rm -rf "$D"
done
