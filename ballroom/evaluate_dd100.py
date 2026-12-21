"""Measure the shipped WebXR pipeline on all three withheld DD100 recordings."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from train_dd100 import load_pairs, prepare

def evaluate(source, package):
    pairs = load_pairs(source)
    entry = Path(__file__).resolve().parents[1]/'webxr/walzer/checks/dd100-evaluate.mjs'
    y = [prepare(p,t)[1] for p in pairs['train'].values() for t in (1.,.92,1.08)]
    results = {}
    with tempfile.TemporaryDirectory() as d:
        template = Path(d)/'mean.f32'
        np.concatenate(y).mean(0,dtype=np.float64).astype('<f4').tofile(template)
        for key,pair in pairs['test'].items():
            result = subprocess.run(['node',str(entry),str(package),str(template)],
                                    input=pair.astype('<f4').tobytes(),check=True,stdout=subprocess.PIPE)
            results[key] = json.loads(result.stdout)
    count=sum(row['frames'] for row in results.values())
    avg={m:{k:round(sum(x[m][k]*x['frames'] for x in results.values())/count,2)
            for k in ('leader','follower','feet')} for m in ['dd100','mean']}
    print(json.dumps({'frames':count,'weighted_cm':avg,'per_take':results},indent=2))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('package',type=Path)
    args=parser.parse_args()
    evaluate(args.source,args.package)
