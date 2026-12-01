import argparse
import json
from pathlib import Path

import torch
from torch.utils.data import DataLoader

from processing.train_model import PatchDataset, evaluate_loader
from processing.models.unet import UNet


def main():
    parser = argparse.ArgumentParser(description="Evaluate a saved SENTINEL U-Net checkpoint.")
    parser.add_argument("--data", required=True, help="Prepared dataset path")
    parser.add_argument("--checkpoint", required=True, help="Saved model checkpoint")
    parser.add_argument("--split", choices=("validation", "test"), default="test")
    parser.add_argument("--device", default="auto")
    arguments = parser.parse_args()
    checkpoint_path = Path(arguments.checkpoint)
    if not checkpoint_path.is_file():
        parser.error(f"Checkpoint not found: {checkpoint_path}")
    device_name = arguments.device
    if device_name == "auto":
        device_name = "cuda" if torch.cuda.is_available() else "cpu"
    if device_name.startswith("cuda") and not torch.cuda.is_available():
        parser.error("CUDA was requested but is unavailable.")
    device = torch.device(device_name)
    checkpoint = torch.load(checkpoint_path, map_location=device, weights_only=True)
    if checkpoint.get("target_semantics") != "event_surface_water":
        parser.error("Checkpoint target semantics are missing or unsupported.")
    model = UNet(
        input_channels=len(checkpoint.get("input_channels", ["VV", "VH"])),
        base_channels=checkpoint.get("base_channels", 16),
    ).to(device)
    model.load_state_dict(checkpoint["model_state_dict"])
    dataset = PatchDataset(Path(arguments.data) / arguments.split)
    metrics = evaluate_loader(
        model,
        DataLoader(dataset, batch_size=8, shuffle=False, num_workers=0),
        device,
    )
    print(json.dumps({
        "split": arguments.split,
        "samples": len(dataset),
        "model_version": checkpoint.get("model_version"),
        "target_semantics": checkpoint["target_semantics"],
        "metrics": metrics,
        "device": str(device),
    }, indent=2))


if __name__ == "__main__":
    main()
