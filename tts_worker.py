import sys
import os
import json
import argparse

# Thiết lập encoding UTF-8 cho stdin/stdout để tránh lỗi tiếng Việt trên Windows CMD
try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stdin.reconfigure(encoding='utf-8')
except Exception:
    pass

RES_PREFIX = "VIENEU_RES:"


def send_json(obj):
    sys.stdout.write(RES_PREFIX + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def run_daemon():
    try:
        from vieneu import Vieneu
    except ImportError:
        send_json({"ready": False, "error": "Chưa cài đặt thư viện 'vieneu'. Hãy chạy 'pip install vieneu'."})
        sys.exit(1)

    try:
        vieneu = Vieneu()
    except Exception as e:
        send_json({"ready": False, "error": f"Lỗi khởi tạo Vieneu(): {e}"})
        sys.exit(1)

    send_json({"ready": True})

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "exit":
                break
            text = req.get("text", "")
            output = req.get("output", "")
            voice = req.get("voice", "Ngọc Trân")

            audio = vieneu.infer(text, voice=voice)
            os.makedirs(os.path.dirname(os.path.abspath(output)), exist_ok=True)
            vieneu.save(audio, output)
            send_json({"id": req_id, "ok": True, "output": output})
        except Exception as e:
            send_json({"id": req_id, "ok": False, "error": str(e)})


def main():
    parser = argparse.ArgumentParser(description="VieNeu-TTS Worker")
    parser.add_argument("--daemon", action="store_true", help="Chạy nền giữ mô hình trong RAM")
    parser.add_argument("--text", type=str, help="Văn bản cần đọc")
    parser.add_argument("--output", type=str, help="Đường dẫn file đầu ra (.wav)")
    parser.add_argument("--voice", type=str, default="Phạm Tuyên", help="Tên giọng đọc")
    args = parser.parse_args()

    if args.daemon:
        run_daemon()
        return

    if not args.text or not args.output:
        print("LỖI: Cần truyền --text và --output (hoặc --daemon).")
        sys.exit(1)

    try:
        from vieneu import Vieneu
    except ImportError:
        print("LỖI: Chưa cài đặt thư viện 'vieneu'. Hãy chạy 'pip install vieneu'.")
        sys.exit(1)

    try:
        print("Khởi tạo VieNeu-TTS (v3 Turbo)...")
        vieneu = Vieneu()

        print(f"Đang sinh âm thanh cho: '{args.text}' với giọng: '{args.voice}'")
        audio = vieneu.infer(args.text, voice=args.voice)

        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)

        vieneu.save(audio, args.output)
        print(f"THÀNH CÔNG: Đã lưu file vào {args.output}")
        sys.exit(0)
    except Exception as e:
        print(f"LỖI trong quá trình sinh âm thanh: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
