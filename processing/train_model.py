import argparse
import json
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, Dataset

from processing.models.unet import UNet


class PatchDataset(Dataset):
    def __init__(self, directory, augment=False):
        self.paths = sorted(Path(directory).glob("*.npz"))
        self.augment = augment
        if not self.paths:
            raise ValueError(f"No prepared .npz patches found in {directory}.")

    def __len__(self):
        return len(self.paths)

    def __getitem__(self, index):
        with np.load(self.paths[index]) as patch:
            image = torch.from_numpy(patch["image"].astype(np.float32, copy=False))
            mask = torch.from_numpy(patch["mask"].astype(np.float32, copy=False))
            valid = torch.from_numpy(patch["valid"].astype(np.float32, copy=False))
        if image.shape[0] != 2 or mask.ndim != 2 or valid.shape != mask.shape:
            raise ValueError(f"Invalid patch structure: {self.paths[index]}")
        if self.augment:
            if torch.rand(()) < 0.5:
                image, mask, valid = image.flip(-1), mask.flip(-1), valid.flip(-1)
            if torch.rand(()) < 0.5:
                image, mask, valid = image.flip(-2), mask.flip(-2), valid.flip(-2)
        return image, mask.unsqueeze(0), valid.unsqueeze(0)


def binary_metrics(true_positive, false_positive, false_negative):
    denominator = 2 * true_positive + false_positive + false_negative
    precision = true_positive / (true_positive + false_positive) if true_positive + false_positive else 0.0
    recall = true_positive / (true_positive + false_negative) if true_positive + false_negative else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "iou": true_positive / (true_positive + false_positive + false_negative)
        if true_positive + false_positive + false_negative else 0.0,
        "dice": 2 * true_positive / denominator if denominator else 0.0,
        "precision": precision,
        "recall": recall,
        "f1": f1,
    }


def evaluate_loader(model, loader, device, loss_function=None):
    model.eval()
    totals = {"tp": 0, "fp": 0, "fn": 0, "loss": 0.0, "batches": 0}
    with torch.no_grad():
        for image, mask, valid in loader:
            image, mask, valid = image.to(device), mask.to(device), valid.to(device)
            logits = model(image)
            valid_pixels = valid.sum()
            if loss_function is not None and valid_pixels.item() > 0:
                loss = loss_function(logits, mask, valid)
                totals["loss"] += float(loss.item())
                totals["batches"] += 1
            predicted = (torch.sigmoid(logits) >= 0.5) & (valid > 0)
            expected = (mask >= 0.5) & (valid > 0)
            totals["tp"] += int((predicted & expected).sum().item())
            totals["fp"] += int((predicted & ~expected & (valid > 0)).sum().item())
            totals["fn"] += int((~predicted & expected).sum().item())
    return {
        **binary_metrics(totals["tp"], totals["fp"], totals["fn"]),
        "loss": totals["loss"] / totals["batches"] if totals["batches"] else None,
    }


def bce_dice_loss(logits, target, valid):
    valid_count = valid.sum().clamp_min(1.0)
    binary_cross_entropy = nn.functional.binary_cross_entropy_with_logits(
        logits,
        target,
        reduction="none",
    )
    binary_cross_entropy = (binary_cross_entropy * valid).sum() / valid_count
    probabilities = torch.sigmoid(logits) * valid
    masked_target = target * valid
    dice = (2 * (probabilities * masked_target).sum() + 1.0) / (
        probabilities.sum() + masked_target.sum() + 1.0
    )
    return binary_cross_entropy + (1.0 - dice)


def load_manifest(data_directory):
    manifest_path = Path(data_directory) / "manifest.json"
    if not manifest_path.is_file():
        raise ValueError(f"Prepared dataset manifest not found: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("target_semantics") != "event_surface_water":
        raise ValueError("Prepared dataset target semantics are missing or unsupported.")
    if manifest.get("dataset") != "Sen1Floods11 v1.1":
        raise ValueError("Training only accepts the declared Sen1Floods11 v1.1 dataset.")
    return manifest


def train(data_directory, checkpoint_path, epochs=20, batch_size=8, learning_rate=0.0003, device_name="auto"):
    if epochs < 1 or batch_size < 1 or learning_rate <= 0:
        raise ValueError("epochs and batch_size must be positive; learning_rate must be greater than zero.")
    manifest = load_manifest(data_directory)
    training = PatchDataset(Path(data_directory) / "train", augment=True)
    validation = PatchDataset(Path(data_directory) / "validation")
    if device_name == "auto":
        device_name = "cuda" if torch.cuda.is_available() else "cpu"
    if device_name.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is unavailable in this PyTorch environment.")
    device = torch.device(device_name)
    training_loader = DataLoader(training, batch_size=batch_size, shuffle=True, num_workers=0)
    validation_loader = DataLoader(validation, batch_size=batch_size, shuffle=False, num_workers=0)
    model = UNet(input_channels=2, base_channels=16).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate)
    checkpoint_path = Path(checkpoint_path)
    checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
    best_iou = -1.0

    for epoch in range(1, epochs + 1):
        model.train()
        loss_total = 0.0
        batch_count = 0
        for image, mask, valid in training_loader:
            image, mask, valid = image.to(device), mask.to(device), valid.to(device)
            optimizer.zero_grad(set_to_none=True)
            loss = bce_dice_loss(model(image), mask, valid)
            loss.backward()
            optimizer.step()
            loss_total += float(loss.item())
            batch_count += 1

        validation_metrics = evaluate_loader(
            model,
            validation_loader,
            device,
            loss_function=bce_dice_loss,
        )
        log_entry = {
            "epoch": epoch,
            "epochs": epochs,
            "training_loss": loss_total / batch_count,
            "validation": validation_metrics,
            "device": str(device),
        }
        print(json.dumps(log_entry), flush=True)
        if validation_metrics["iou"] > best_iou:
            best_iou = validation_metrics["iou"]
            torch.save({
                "model_state_dict": model.state_dict(),
                "model": "SENTINEL compact U-Net",
                "model_version": "unet-s1-v1",
                "input_channels": ["VV", "VH"],
                "input_normalization": "dB clipped to [-30, 0], scaled to [0, 1]",
                "target_semantics": manifest["target_semantics"],
                "dataset": manifest["dataset"],
                "epoch": epoch,
                "validation_metrics": validation_metrics,
                "base_channels": 16,
            }, checkpoint_path)

    if best_iou < 0:
        raise RuntimeError("Training completed without a validation checkpoint.")
    return {
        "checkpoint": str(checkpoint_path),
        "best_validation_iou": best_iou,
        "device": str(device),
        "dataset": manifest["dataset"],
        "target_semantics": manifest["target_semantics"],
    }


def main():
    parser = argparse.ArgumentParser(description="Train a compact U-Net on prepared Sen1Floods11 chips.")
    parser.add_argument("--data", required=True, help="Prepared dataset path")
    parser.add_argument("--checkpoint", required=True, help="Checkpoint destination outside Git")
    parser.add_argument("--epochs", type=int, default=20)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--learning-rate", type=float, default=0.0003)
    parser.add_argument("--device", default="auto", help="auto, cpu, or cuda")
    parser.add_argument("--seed", type=int, default=42)
    arguments = parser.parse_args()
    random.seed(arguments.seed)
    np.random.seed(arguments.seed)
    torch.manual_seed(arguments.seed)
    try:
        result = train(
            arguments.data,
            arguments.checkpoint,
            arguments.epochs,
            arguments.batch_size,
            arguments.learning_rate,
            arguments.device,
        )
    except (OSError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
