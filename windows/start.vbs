' Starts the pharmacy program hidden (if not already running) and opens it in an app window.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = root
Set env = sh.Environment("PROCESS")
env("PORT") = "3000"
env("REQUIRE_SETUP") = "1"
' If the program is already running, the second copy exits by itself (port in use).
If Not fso.FolderExists(root & "\data") Then fso.CreateFolder(root & "\data")
' Use the private Node.js that the installer placed in the program folder, if present.
nodeExe = "node"
If fso.FileExists(root & "\node\node.exe") Then nodeExe = """" & root & "\node\node.exe"""
sh.Run "cmd /c """ & nodeExe & " --disable-warning=ExperimentalWarning server\index.js >> data\program.log 2>&1""", 0, False
If WScript.Arguments.Count > 0 Then
  If WScript.Arguments(0) = "/background" Then WScript.Quit
End If
' Wait until the program answers (first start creates the database), up to 30 seconds.
For i = 1 To 60
  WScript.Sleep 500
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP")
  http.Open "GET", "http://127.0.0.1:3000/api/me", False
  http.Send
  ready = (Err.Number = 0)
  If ready Then ready = (http.Status = 200)
  Err.Clear
  On Error GoTo 0
  If ready Then Exit For
Next
On Error Resume Next
sh.Run "msedge --app=http://localhost:3000", 1, False
If Err.Number <> 0 Then
  Err.Clear
  sh.Run "http://localhost:3000", 1, False
End If
