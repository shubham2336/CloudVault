# ☁️ CloudVault – Mini Cloud File Sharing System

CloudVault is a web-based mini cloud file-sharing application developed using Python Flask, SQLite, HTML, CSS, and JavaScript.

It allows registered users to securely upload, manage, download, and share files through a web interface.

## 🚀 Features

- Admin login and dashboard
- User registration and login
- Approved-email-based registration
- Secure password hashing
- File upload and download
- File deletion and management
- SQLite database integration
- Persistent file storage
- Session-based authentication

## 🛠️ Technologies Used

| Technology | Purpose |
|---|---|
| HTML | Frontend structure |
| CSS | Styling |
| JavaScript | Frontend functionality |
| Python Flask | Backend |
| SQLite | Database |
| Git & GitHub | Version control |

## 📁 Project Structure

```text
CloudVault/
├── app.py
├── requirements.txt
├── .gitignore
├── static/
│   ├── css/
│   └── js/
├── templates/
│   ├── index.html
│   ├── login.html
│   ├── register.html
│   ├── admin-login.html
│   └── admin.html
├── uploads/
└── database.db
```

## ⚙️ Installation and Setup

### 1. Clone the repository

```bash
git clone https://github.com/shubham2336/CloudVault.git
```

### 2. Open the project folder

```bash
cd CloudVault
```

### 3. Create a virtual environment

```bash
python -m venv .venv
```

### 4. Activate the virtual environment

Windows PowerShell:

```powershell
.venv\Scripts\activate
```

### 5. Install dependencies

```bash
pip install -r requirements.txt
```

### 6. Initialize the admin account

Follow the admin setup instructions configured in the Flask application.

### 7. Run the application

```bash
python app.py
```

### 8. Open in browser

```text
http://127.0.0.1:5000
```

## 🔐 Security

- Passwords are stored using secure hashing.
- User authentication is session-based.
- Registration is restricted to approved email addresses.
- Uploaded files are stored on the server.
- Sensitive configuration and local database files are excluded from Git.

## 🎯 Project Objective

The objective of CloudVault is to understand the practical implementation of client-server architecture, backend development, database integration, user authentication, and file management.

## 👨‍💻 Developer

**Shubham Ambhore**

Computer Engineering / Electronics and Telecommunication Project

---

⭐ If you find this project interesting, feel free to explore the repository!
