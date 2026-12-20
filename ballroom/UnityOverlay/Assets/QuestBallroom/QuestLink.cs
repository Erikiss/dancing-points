#if UNITY_EDITOR
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using UnityEngine;

namespace QuestBallroom
{
    // One play session per USB recording. Only loopback, no blocked reads in Update.
    sealed class QuestLink : IDisposable
    {
        readonly TcpClient client = new TcpClient { NoDelay = true, SendTimeout = 50 };
        readonly NetworkStream stream;
        readonly byte[] line = new byte[4096];
        readonly byte[] buffer = new byte[16384];
        int length;
        public bool Ended { get; private set; }

        public QuestLink()
        {
            try
            {
                client.Connect(IPAddress.Loopback, 8766);
                stream = client.GetStream();
                Send("{\"hello\":\"dp-quest/1\"}");
            }
            catch
            {
                client.Close();
                throw;
            }
        }

        public void Send(string json)
        {
            byte[] data = Encoding.UTF8.GetBytes(json + "\n");
            stream.Write(data, 0, data.Length);
        }

        public void Poll(Action<QuestFrame> receive)
        {
            // Snapshot the pending bytes before inference. A slow GPU cannot trap Update forever.
            int pending = client.Available;
            if (pending == 0 && client.Client.Poll(0, SelectMode.SelectRead))
            {
                if (client.Available == 0) throw new EndOfStreamException("Quest getrennt.");
                return;
            }
            if (pending > 65536) throw new IOException("USB-Rückstau. Lokale Quest-Aufnahme für Replay verwenden.");
            while (pending > 0)
            {
                int n = stream.Read(buffer, 0, Math.Min(pending, buffer.Length));
                if (n == 0) throw new EndOfStreamException();
                pending -= n;
                for (int i = 0; i < n; i++)
                {
                    if (buffer[i] != 10)
                    {
                        if (length == line.Length) throw new InvalidDataException("Zu große Pose.");
                        line[length++] = buffer[i];
                        continue;
                    }
                    var f = JsonUtility.FromJson<QuestFrame>(Encoding.UTF8.GetString(line, 0, length));
                    length = 0;
                    if (f == null) throw new InvalidDataException("Leere Pose.");
                    if (f.end) { Ended = true; return; }
                    receive(f);
                }
            }
        }

        public void Dispose() => client.Close();
    }
}
#endif
