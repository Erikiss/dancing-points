#if UNITY_EDITOR
using UnityEditor;

namespace QuestBallroom
{
    public sealed class BallroomMonitor : EditorWindow
    {
        [MenuItem("Ballroom/Ansicht und Wiedergabe")]
        public static void Open() => GetWindow<BallroomMonitor>("Ballroom");
        void OnInspectorUpdate() => Repaint();
        void OnGUI()
        {
            if (QuestWaltz.Active) QuestWaltz.Active.Controls();
            else EditorGUILayout.HelpBox("Im Menü Ballroom eine Aufnahme oder Live starten.", MessageType.Info);
        }
    }
}
#endif
