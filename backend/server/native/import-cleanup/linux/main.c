/* SPDX-License-Identifier: AGPL-3.0-only
 * Narrow unprivileged Linux import-cleanup helper. Cleanup mode has no subprocess,
 * shell, recursive
 * deletion, overwrite/rollback of source paths, or source permission repair.
 * Original inodes move to private recovery custody; they are never unlinked here.
 * Cooperative editor profile: external editors must be closed by the user.
 * Byte/identity checks detect changes but do not exclude external namespace races.
 */
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#ifndef __linux__
#error "This adapter is Linux-only; other platforms must fail explicitly."
#endif
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <sys/syscall.h>
#include <sys/xattr.h>
#include <fcntl.h>
#include <unistd.h>
#include <signal.h>
#include <dirent.h>
#include <errno.h>
#include <stdint.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>

/* Service-owned Git calls only. The inherited flock survives loss of the JS
 * coordinator AND this helper while Git still owns it. This is lifecycle
 * exclusion, not a filesystem sandbox or authority granted by process metadata. */
static int git_read(int fd,void *out,size_t n) {
    size_t at=0;while(at<n){ssize_t r=read(fd,(char *)out+at,n-at);
        if(r<0&&errno==EINTR)continue;
        if(r<=0)return 0;
        at+=(size_t)r;
    }return 1;
}
static int git_write(int fd,const void *out,size_t n) {
    size_t at=0;while(at<n){ssize_t r=write(fd,(const char *)out+at,n-at);
        if(r<0&&errno==EINTR)continue;
        if(r<=0)return 0;
        at+=(size_t)r;
    }return 1;
}
static int git_num(uint32_t *n) {
    unsigned char b[4];if(!git_read(0,b,4))return 0;
    *n=((uint32_t)b[0]<<24)|((uint32_t)b[1]<<16)|((uint32_t)b[2]<<8)|b[3];return 1;
}
static char *git_bytes(uint32_t limit,uint32_t *length,int text) {
    uint32_t n;if(!git_num(&n)||n>limit)return NULL;
    char *s=malloc((size_t)n+1);if(!s)return NULL;
    if(!git_read(0,s,n)||(text&&memchr(s,0,n))){free(s);return NULL;}
    s[n]=0;*length=n;return s;
}
static int git_send_num(uint32_t n) {
    unsigned char b[4]={(unsigned char)(n>>24),(unsigned char)(n>>16),(unsigned char)(n>>8),(unsigned char)n};
    return git_write(1,b,4);
}
static int git_memory(const char *name,size_t maximum) {
    int fd=memfd_create(name,MFD_CLOEXEC|MFD_ALLOW_SEALING);
    if(fd<0||ftruncate(fd,(off_t)maximum)||fcntl(fd,F_ADD_SEALS,F_SEAL_GROW)<0){if(fd>=0)close(fd);return -1;}
    return fd;
}
static int git_output(int fd) {
    off_t n=lseek(fd,0,SEEK_CUR);if(n<0||n>8*1024*1024||!git_send_num((uint32_t)n)||lseek(fd,0,SEEK_SET)<0)return 0;
    char buffer[16384];while(n){size_t size=n>(off_t)sizeof buffer?sizeof buffer:(size_t)n;
        if(!git_read(fd,buffer,size)||!git_write(1,buffer,size))return 0;
        n-=(off_t)size;
    }return 1;
}
static int git_resource(int argc,char **argv) {
    if(argc!=4||geteuid()!=getuid()||getegid()!=getgid()||argv[2][0]!='/'||argv[3][0]!='/')return 80;
    /* Node validates protected ancestors with the same custody policy before entry. */
    int lock=open(argv[3],O_RDWR|O_CREAT|O_NOFOLLOW,0600);struct stat s;
    if(lock<0||fstat(lock,&s)||!S_ISREG(s.st_mode)||s.st_uid!=geteuid()||s.st_nlink!=1||(s.st_mode&07777)!=0600)return 81;
    if(flock(lock,LOCK_EX|LOCK_NB)){git_write(1,"HELD\n",5);close(lock);return 0;}
    if(!git_write(1,"READY\n",6))return 82;
    const char *allowed[]={"rev-parse","symbolic-ref","ls-tree","ls-files","cat-file","hash-object",
        "read-tree","update-index","write-tree","commit-tree","update-ref","status","diff-tree","merge-base","rev-list",NULL};
    for(;;) {
        uint32_t count;if(!git_num(&count))break;if(!count)break;if(count>64)return 83;
        char *args[96];int at=0;
        args[at++]="/usr/bin/git";args[at++]="--no-replace-objects";
        const char *settings[]={"core.hooksPath=/dev/null","core.fsmonitor=false","commit.gpgsign=false",
            "gc.auto=0","maintenance.auto=false","protocol.allow=never",NULL};
        for(size_t i=0;settings[i];i++){args[at++]="-c";args[at++]=(char *)settings[i];}
        uint32_t n;char *directory=git_bytes(4096,&n,1);if(!directory||directory[0]!='/')return 84;
        args[at++]="-C";args[at++]=directory;
        int first=at;
        for(uint32_t i=0;i<count;i++){args[at]=git_bytes(65536,&n,1);if(!args[at])return 85;at++;}
        args[at]=NULL;int valid=0;
        for(size_t i=0;allowed[i];i++)if(!strcmp(args[first],allowed[i]))valid=1;
        if(!valid)return 86;
        char *index=git_bytes(4096,&n,1);if(!index||(*index&&index[0]!='/'))return 87;
        uint32_t input_length;char *input=git_bytes(2*1024*1024,&input_length,0);if(!input)return 88;
        int in=git_memory("writhelm-git-input",input_length);
        int out=git_memory("writhelm-git-output",8*1024*1024),err=git_memory("writhelm-git-error",65536);
        if(in<0||out<0||err<0||!git_write(in,input,input_length)||lseek(in,0,SEEK_SET)<0)return 89;
        free(input);
        char *environment[]={"PATH=/usr/bin:/bin","LANG=C","LC_ALL=C","GIT_CONFIG_NOSYSTEM=1",
            "GIT_CONFIG_GLOBAL=/dev/null","GIT_TERMINAL_PROMPT=0","GIT_OPTIONAL_LOCKS=0","GIT_NO_REPLACE_OBJECTS=1",
            "GIT_LITERAL_PATHSPECS=1","GIT_AUTHOR_NAME=Writhelm import","GIT_AUTHOR_EMAIL=import@writhelm.invalid",
            "GIT_COMMITTER_NAME=Writhelm import","GIT_COMMITTER_EMAIL=import@writhelm.invalid",
            "GIT_AUTHOR_DATE=2000-01-01T00:00:00Z","GIT_COMMITTER_DATE=2000-01-01T00:00:00Z",NULL,NULL};
        char *index_env=NULL;
        if(*index){if(asprintf(&index_env,"GIT_INDEX_FILE=%s",index)<0)return 90;environment[15]=index_env;}
        pid_t child=fork();if(child<0)return 91;
        if(!child){
            if(dup2(in,0)<0||dup2(out,1)<0||dup2(err,2)<0)_exit(92);
            /* Deliberately keep lock inherited across exec; close-on-exec memfds
             * have already been duplicated to standard descriptors. */
            execve("/usr/bin/git",args,environment);_exit(93);
        }
        int status;struct timespec start,now;clock_gettime(CLOCK_MONOTONIC,&start);
        for(;;){
            pid_t done=waitpid(child,&status,WNOHANG);if(done==child)break;
            if(done<0&&errno!=EINTR)return 94;
            clock_gettime(CLOCK_MONOTONIC,&now);
            int64_t elapsed=((int64_t)now.tv_sec-start.tv_sec)*1000000000LL+now.tv_nsec-start.tv_nsec;
            if(elapsed>=10000000000LL){kill(child,SIGKILL);while(waitpid(child,&status,0)<0)if(errno!=EINTR)return 95;break;}
            struct timespec pause={0,1000000};nanosleep(&pause,NULL);
        }
        uint32_t code=WIFEXITED(status)?(uint32_t)WEXITSTATUS(status):256u;
        int sent=git_send_num(code)&&git_output(out)&&git_output(err);
        close(in);close(out);close(err);free(index);free(index_env);
        for(int i=first;i<at;i++)free(args[i]);
        free(directory);
        if(!sent)break;
    }
    close(lock);return 0;
}

#define MAX_FILE (1024u * 1024u)
#define CLEANUP_MAX_INPUT (2u * MAX_FILE + 16384u)
#define MAX_CUSTODY (64u * 1024u * 1024u)
#ifndef RENAME_NOREPLACE
#define RENAME_NOREPLACE 1
#endif
enum { FENCE=1, APPLY=2, OBSERVE=3, CONTINUE=4 };
static const unsigned char magic[8]={'W','I','C','L',0,0,0,1};
static struct {
    uint32_t command, replace;
    char *root, *custody, *path;
    uint64_t root_dev,root_ino,custody_dev,custody_ino,file_dev,file_ino;
    unsigned char token[16], previous[16], effect[16], context[32];
    unsigned char *before,*after,*body;
    size_t before_len,after_len,body_len;
} q;
static int root_fd=-1,custody_fd=-1,scope_fd=-1,effect_fd=-1,parent_fd=-1,original_fd=-1,after_fd=-1;
static char leaf[4097];
static struct stat original_stat;
static void hex(char *out,const unsigned char *in,size_t n) {
    static const char digits[]="0123456789abcdef";
    for(size_t i=0;i<n;i++){out[2*i]=digits[in[i]>>4];out[2*i+1]=digits[in[i]&15];}out[2*n]=0;
}
static int zero(const unsigned char *p,size_t n){for(size_t i=0;i<n;i++)if(p[i])return 0;return 1;}
static size_t reply(char *out,size_t maximum,const char *status) {
    char token[33],effect[33],context[65];
    hex(token,q.token,16);hex(effect,q.effect,16);hex(context,q.context,32);
    int n=snprintf(out,maximum,"{\"formatVersion\":1,\"profile\":\"linux-cooperative-v1\","
        "\"status\":\"%s\",\"effectId\":\"%s\",\"leaseToken\":\"%s\",\"contextDigest\":\"%s\","
        "\"rootDevice\":\"%" PRIu64 "\",\"rootInode\":\"%" PRIu64 "\"}\n",
        status,effect,token,context,q.root_dev,q.root_ino);
    if(n<0 || (size_t)n>=maximum)_exit(70);
    return (size_t)n;
}
static void finish(const char *status) {
    char out[1024];size_t n=reply(out,sizeof out,status),at=0;
    while(at<n){ssize_t r=write(STDOUT_FILENO,out+at,n-at);if(r<=0)_exit(74);at+=(size_t)r;}
    exit(0);
}
static void checkpoint(const char *name) {
#ifdef WRITHELM_TESTING
    const char *stop=getenv("WRITHELM_CLEANUP_TEST_STOP");
    if(stop && !strcmp(stop,name))_exit(86);
#else
    (void)name;
#endif
}
static void fail_io(void){finish("UNKNOWN");}
static void sync_fd(int fd){if(fsync(fd))fail_io();}
static int checked_stat(int fd,struct stat *s,int directory) {
    if(fstat(fd,s) || s->st_uid!=geteuid())return 0;
    if(directory)return S_ISDIR(s->st_mode) && !(s->st_mode&0077);
    return S_ISREG(s->st_mode) && s->st_nlink==1 && !(s->st_mode&07000);
}
static int same_object(const struct stat *s,uint64_t dev,uint64_t ino) {
    return (uint64_t)s->st_dev==dev && (uint64_t)s->st_ino==ino;
}
static int regular_at(int dir,const char *name,struct stat *s) {
    return !fstatat(dir,name,s,AT_SYMLINK_NOFOLLOW) && S_ISREG(s->st_mode) &&
        s->st_uid==geteuid() && s->st_nlink==1 && !(s->st_mode&07000);
}
static int exists_at(int dir,const char *name) {
    struct stat s;if(!fstatat(dir,name,&s,AT_SYMLINK_NOFOLLOW))return 1;
    if(errno==ENOENT)return 0;
    finish("HELD");return 0;
}
static unsigned char *read_file(int fd,size_t *length,size_t maximum) {
    struct stat s;if(!checked_stat(fd,&s,0) || s.st_size<0 || (uint64_t)s.st_size>maximum)finish("HELD");
    size_t n=(size_t)s.st_size,at=0;unsigned char *p=malloc(n?n:1);if(!p)finish("HELD");
    while(at<n){ssize_t r=pread(fd,p+at,n-at,(off_t)at);if(r<=0){free(p);finish("HELD");}at+=(size_t)r;}
    struct stat end;if(fstat(fd,&end) || end.st_size!=s.st_size ||
        end.st_mtim.tv_sec!=s.st_mtim.tv_sec || end.st_mtim.tv_nsec!=s.st_mtim.tv_nsec ||
        end.st_ctim.tv_sec!=s.st_ctim.tv_sec || end.st_ctim.tv_nsec!=s.st_ctim.tv_nsec){free(p);finish("HELD");}
    *length=n;return p;
}
static int bytes_equal(int fd,const unsigned char *expected,size_t n) {
    size_t actual;unsigned char *p=read_file(fd,&actual,CLEANUP_MAX_INPUT);
    int equal=actual==n && !memcmp(p,expected,n);free(p);return equal;
}
static int open_metadata(int dir,const char *name) {
    int fd=openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)finish(errno==ENOENT?"UNKNOWN":"HELD");
    struct stat s;if(!checked_stat(fd,&s,0) || (s.st_mode&0777)!=0600)finish("HELD");
    return fd;
}
static void write_all(int fd,const unsigned char *bytes,size_t n,size_t at) {
    while(at<n){ssize_t r=pwrite(fd,bytes+at,n-at,(off_t)at);if(r<=0)fail_io();at+=(size_t)r;}
}
static int rename_once(int from,const char *name,int to,const char *target) {
    return (int)syscall(SYS_renameat2,from,name,to,target,RENAME_NOREPLACE);
}
/* Only completes an exact prefix in our private metadata. Never overwrites a
 * conflicting record or an unknown source file. Root resource lock is held. */
static void publish_blob(int dir,const char *name,const unsigned char *bytes,size_t n) {
    if(exists_at(dir,name)){
        int fd=open_metadata(dir,name);int equal=bytes_equal(fd,bytes,n);close(fd);
        if(!equal)finish("UNKNOWN");
        return;
    }
    char pending[96];if(snprintf(pending,sizeof pending,"%s.pending",name)>=(int)sizeof pending)finish("INVALID");
    int fd=openat(dir,pending,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0){
        if(errno!=EEXIST)fail_io();
        fd=openat(dir,pending,O_RDWR|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
        struct stat s;if(fd<0 || !checked_stat(fd,&s,0) || (s.st_mode&0777)!=0600)finish("HELD");
    }
    size_t have;unsigned char *prefix=read_file(fd,&have,CLEANUP_MAX_INPUT);
    if(have>n || memcmp(prefix,bytes,have)){free(prefix);finish("UNKNOWN");}free(prefix);
    write_all(fd,bytes,n,have);sync_fd(fd);close(fd);
    if(rename_once(dir,pending,dir,name))finish(errno==ENOSYS || errno==EINVAL || errno==EOPNOTSUPP?"UNSUPPORTED":"UNKNOWN");
    sync_fd(dir);
}
static int valid_component(const char *s) {
    if(!*s || !strcmp(s,".") || !strcmp(s,"..") || !strcasecmp(s,".git"))return 0;
    for(const unsigned char *p=(const unsigned char *)s;*p;p++)
        if(*p<32 || *p==127 || *p=='\\' || *p==':')return 0;
    return 1;
}
static int open_absolute(const char *path,int protected_path,uint64_t forbidden_dev,uint64_t forbidden_ino) {
    if(path[0]!='/' || !path[1] || path[strlen(path)-1]=='/')finish("INVALID");
    int current=open("/",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(current<0)finish("HELD");
    char *copy=strdup(path+1);if(!copy)finish("HELD");
    char *start=copy;
    for(char *p=copy;;p++)if(*p=='/' || !*p){
        int last=!*p;*p=0;if(!valid_component(start))finish("INVALID");
        int next=openat(current,start,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(next<0)finish("HELD");
        struct stat s;if(fstat(next,&s))finish("HELD");
        if(forbidden_ino && same_object(&s,forbidden_dev,forbidden_ino))finish("HELD");
        if(protected_path && (s.st_uid!=0 && s.st_uid!=geteuid()))finish("HELD");
        if(protected_path && (s.st_mode&0022) && !(s.st_uid==0 && (s.st_mode&S_ISVTX)))finish("HELD");
        close(current);current=next;
        if(last)break;
        start=p+1;
    }
    free(copy);return current;
}
static void budget(int dir,int depth,size_t *count,uint64_t *bytes) {
    int copy=openat(dir,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(copy<0)finish("HELD");
    DIR *d=fdopendir(copy);if(!d){close(copy);finish("HELD");}
    struct dirent *e;
    while((e=readdir(d))){
        if(!strcmp(e->d_name,".") || !strcmp(e->d_name,".."))continue;
        if(++*count>4096)finish("HELD");
        struct stat s;if(fstatat(dir,e->d_name,&s,AT_SYMLINK_NOFOLLOW) || s.st_uid!=geteuid())finish("HELD");
        if(S_ISDIR(s.st_mode)){
            if(depth>=2 || (s.st_mode&0077))finish("HELD");
            int child=openat(dir,e->d_name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(child<0)finish("HELD");
            budget(child,depth+1,count,bytes);close(child);
        }else{
            if(!S_ISREG(s.st_mode) || s.st_nlink!=1 || s.st_size<0 || (uint64_t)s.st_size>CLEANUP_MAX_INPUT)finish("HELD");
            *bytes+=(uint64_t)s.st_size;if(*bytes>MAX_CUSTODY)finish("HELD");
        }
    }
    closedir(d);
}
static void advisory_lock(int fd) {
    /* Advisory only: protects cooperating users, not arbitrary editors. The
     * custody-wide lock separately serializes this component's own effects. */
    if(flock(fd,LOCK_EX|LOCK_NB))finish("HELD");
}
static void recheck_content(void) {
    if(original_fd>=0 && !bytes_equal(original_fd,q.before,q.before_len))finish("SOURCE_CHANGED");
    if(after_fd>=0 && !bytes_equal(after_fd,q.after,q.after_len))finish("SOURCE_CHANGED");
}
static void parent(void) {
    char *copy=strdup(q.path);if(!copy)finish("HELD");
    int current=openat(root_fd,".",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(current<0)finish("HELD");
    char *part=copy;
    for(char *p=copy;;p++)if(*p=='/' || !*p){
        int last=!*p;*p=0;if(!valid_component(part))finish("INVALID");
        if(last){strcpy(leaf,part);break;}
        int next=openat(current,part,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(next<0)finish("SOURCE_CHANGED");
        close(current);current=next;part=p+1;
    }
    free(copy);parent_fd=current;
}
static int current_parent(void) {
    int live=open_absolute(q.root,0,0,0);struct stat root;
    if(fstat(live,&root) || !same_object(&root,q.root_dev,q.root_ino)){close(live);return 0;}close(live);
    int old=parent_fd;parent_fd=-1;parent();int current=parent_fd;
    struct stat a,b;int equal=!fstat(old,&a) && !fstat(current,&b) &&
        a.st_dev==b.st_dev && a.st_ino==b.st_ino;
    close(current);parent_fd=old;return equal;
}
static int open_original(int in_custody) {
    int dir=in_custody?effect_fd:parent_fd;const char *name=in_custody?"before":leaf;
    int fd=openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);if(fd<0)finish(in_custody?"UNKNOWN":"SOURCE_CHANGED");
    struct stat s;if(!checked_stat(fd,&s,0) || !same_object(&s,q.file_dev,q.file_ino) ||
        s.st_size!=(off_t)q.before_len)finish(in_custody?"UNKNOWN":"SOURCE_CHANGED");
    advisory_lock(fd);
    if(!bytes_equal(fd,q.before,q.before_len))finish(in_custody?"UNKNOWN":"SOURCE_CHANGED");
    if(q.replace){
        ssize_t attrs=flistxattr(fd,NULL,0);
        if(attrs!=0)finish("UNSUPPORTED"); /* Do not silently lose ACLs/signatures/xattrs. */
    }
    original_stat=s;return fd;
}
static void new_id(unsigned char out[40],const struct stat *s) {
    uint64_t values[5]={(uint64_t)s->st_dev,(uint64_t)s->st_ino,(uint64_t)(s->st_mode&0777),
        (uint64_t)s->st_uid,(uint64_t)s->st_gid};
    for(size_t i=0;i<5;i++)for(size_t j=0;j<8;j++)out[i*8+j]=(unsigned char)(values[i]>>(56-8*j));
}
static int matches_new_id(int fd) {
    if(!exists_at(effect_fd,"newid"))return 0;
    struct stat s;if(!checked_stat(fd,&s,0))return 0;
    unsigned char expected[40];new_id(expected,&s);
    int record=open_metadata(effect_fd,"newid");int equal=bytes_equal(record,expected,sizeof expected);close(record);
    return equal;
}
static void prepare_after(void) {
    if(!q.replace)return;
    after_fd=openat(effect_fd,"after",O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(after_fd<0){
        if(errno!=EEXIST)fail_io();
        after_fd=openat(effect_fd,"after",O_RDWR|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
        if(after_fd<0)finish("UNKNOWN");
    }
    struct stat s;if(!checked_stat(after_fd,&s,0))finish("HELD");
    advisory_lock(after_fd);
    size_t have;unsigned char *prefix=read_file(after_fd,&have,MAX_FILE);
    if(have>q.after_len || memcmp(prefix,q.after,have)){free(prefix);finish("UNKNOWN");}free(prefix);
    if(exists_at(effect_fd,"newid")){
        if(!matches_new_id(after_fd) || !bytes_equal(after_fd,q.after,q.after_len))finish("UNKNOWN");
        return;
    }
    write_all(after_fd,q.after,q.after_len,have);
    if(fchown(after_fd,original_stat.st_uid,original_stat.st_gid) || fchmod(after_fd,original_stat.st_mode&0777))fail_io();
    sync_fd(after_fd);
    if(fstat(after_fd,&s))fail_io();
    unsigned char identity[40];new_id(identity,&s);publish_blob(effect_fd,"newid",identity,sizeof identity);
    sync_fd(effect_fd);
}
static void success(void) {
    recheck_content();
    char out[1024];size_t n=reply(out,sizeof out,"AFTER");
    publish_blob(effect_fd,"receipt",(const unsigned char *)out,n);
    checkpoint("receipt");
    finish("AFTER");
}
static void existing_receipt(void) {
    char out[1024];size_t n=reply(out,sizeof out,"AFTER");
    int receipt=open_metadata(effect_fd,"receipt");int equal=bytes_equal(receipt,(const unsigned char *)out,n);close(receipt);
    if(!equal)finish("UNKNOWN");
    /* Settled original outcome, not today's source eligibility. No source writes
     * or fresh deletion when somebody recreates/edits the source after success. */
    finish("AFTER");
}
static void effect(int fresh) {
    if(exists_at(effect_fd,"receipt"))existing_receipt();
    parent();
    int captured=exists_at(effect_fd,"before");
    if(captured){
        original_fd=open_original(1);
        if(exists_at(parent_fd,leaf)){
            if(!q.replace)finish("UNKNOWN");
            after_fd=openat(parent_fd,leaf,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
            if(after_fd<0 || !matches_new_id(after_fd))finish("UNKNOWN");
            advisory_lock(after_fd);
            if(!bytes_equal(after_fd,q.after,q.after_len))finish("UNKNOWN");
            success();
        }
        if(!q.replace)success();
        if(q.command!=CONTINUE)finish("PARTIAL");
    }else{
        original_fd=open_original(0);
        if(q.command==OBSERVE || (!fresh && q.command==APPLY))finish("BEFORE");
    }
    struct stat parent_stat,custody_stat;
    if(fstat(parent_fd,&parent_stat) || fstat(effect_fd,&custody_stat))fail_io();
    if(parent_stat.st_dev!=custody_stat.st_dev || original_stat.st_dev!=custody_stat.st_dev)finish("UNSUPPORTED");
    prepare_after();checkpoint("prepared");
    if(!captured){
        if(!current_parent())finish("SOURCE_CHANGED");
        struct stat current;
        if(!regular_at(parent_fd,leaf,&current) || !same_object(&current,q.file_dev,q.file_ino))finish("SOURCE_CHANGED");
        recheck_content();
        if(rename_once(parent_fd,leaf,effect_fd,"before"))finish(errno==EXDEV || errno==EINVAL || errno==ENOSYS?"UNSUPPORTED":"UNKNOWN");
        sync_fd(parent_fd);sync_fd(effect_fd);
        if(!regular_at(effect_fd,"before",&current) || !same_object(&current,q.file_dev,q.file_ino))finish("UNKNOWN");
    }
    checkpoint("captured");
    if(q.replace){
        recheck_content();
        if(!current_parent())finish("UNKNOWN");
        if(rename_once(effect_fd,"after",parent_fd,leaf))finish("UNKNOWN"); /* NEVER replace an outside writer's file. */
        sync_fd(parent_fd);sync_fd(effect_fd);
        struct stat installed;
        if(!regular_at(parent_fd,leaf,&installed) || !matches_new_id(after_fd))finish("UNKNOWN");
        struct stat actual;if(fstat(after_fd,&actual) || actual.st_dev!=installed.st_dev || actual.st_ino!=installed.st_ino)finish("UNKNOWN");
    }
    checkpoint("installed");success();
}
static uint32_t u32(unsigned char **p,unsigned char *end) {
    if((size_t)(end-*p)<4)finish("INVALID");
    uint32_t v=0;for(int i=0;i<4;i++)v=(v<<8)|*(*p)++;return v;
}
static uint64_t u64(unsigned char **p,unsigned char *end) {
    if((size_t)(end-*p)<8)finish("INVALID");
    uint64_t v=0;for(int i=0;i<8;i++)v=(v<<8)|*(*p)++;return v;
}
static void fixed(unsigned char **p,unsigned char *end,unsigned char *out,size_t n) {
    if((size_t)(end-*p)<n)finish("INVALID");
    memcpy(out,*p,n);*p+=n;
}
static char *string(unsigned char **p,unsigned char *end) {
    uint32_t n=u32(p,end);if(n>4096 || (size_t)(end-*p)<n || memchr(*p,0,n))finish("INVALID");
    char *s=malloc((size_t)n+1);if(!s)finish("HELD");memcpy(s,*p,n);s[n]=0;*p+=n;return s;
}
static void parse(void) {
    unsigned char *input=malloc(CLEANUP_MAX_INPUT+1);if(!input)finish("HELD");
    size_t n=0;for(;;){ssize_t r=read(STDIN_FILENO,input+n,CLEANUP_MAX_INPUT+1-n);if(r<0)finish("INVALID");if(!r)break;n+=(size_t)r;if(n>CLEANUP_MAX_INPUT)finish("INVALID");}
    if(n<12 || memcmp(input,magic,8))finish("INVALID");
    unsigned char *p=input+8,*end=input+n;q.command=u32(&p,end);
    q.body=p;q.body_len=(size_t)(end-p);
    q.root=string(&p,end);q.custody=string(&p,end);
    q.root_dev=u64(&p,end);q.root_ino=u64(&p,end);q.custody_dev=u64(&p,end);q.custody_ino=u64(&p,end);
    fixed(&p,end,q.token,16);fixed(&p,end,q.previous,16);fixed(&p,end,q.effect,16);fixed(&p,end,q.context,32);
    q.path=string(&p,end);q.file_dev=u64(&p,end);q.file_ino=u64(&p,end);q.replace=u32(&p,end);
    q.before_len=u32(&p,end);if(q.before_len>MAX_FILE || (size_t)(end-p)<q.before_len)finish("INVALID");q.before=p;p+=q.before_len;
    q.after_len=u32(&p,end);if(q.after_len>MAX_FILE || (size_t)(end-p)<q.after_len)finish("INVALID");q.after=p;p+=q.after_len;
    if(p!=end || q.command<FENCE || q.command>CONTINUE || !q.root_ino || !q.custody_ino ||
        zero(q.token,16) || zero(q.context,32) || q.replace>1)finish("INVALID");
    if(q.command==FENCE){
        if(*q.path || q.before_len || q.after_len || !zero(q.effect,16) || q.file_dev || q.file_ino || q.replace)finish("INVALID");
    }else if(!*q.path || q.path[0]=='/' || !q.before_len || !q.file_ino || zero(q.effect,16) ||
        (!q.replace && q.after_len))finish("INVALID");
}
int main(int argc,char **argv) {
    if(argc>=2&&!strcmp(argv[1],"--git-resource"))return git_resource(argc,argv);
    if(argc==2 && !strcmp(argv[1],"--probe")){
        puts("{\"formatVersion\":1,\"profile\":\"linux-cooperative-v1\",\"protocol\":\"writhelm-import-cleanup-v1\"}");return 0;
    }
    if(argc!=2 || strcmp(argv[1],"--request") || geteuid()!=getuid() || getegid()!=getgid())finish("INVALID");
    umask(0077);parse();
    root_fd=open_absolute(q.root,0,0,0);struct stat root;
    if(fstat(root_fd,&root) || !same_object(&root,q.root_dev,q.root_ino))finish("SOURCE_CHANGED");
    custody_fd=open_absolute(q.custody,1,q.root_dev,q.root_ino);struct stat custody;
    if(!checked_stat(custody_fd,&custody,1) || !same_object(&custody,q.custody_dev,q.custody_ino))finish("HELD");
    /* Reject both nesting directions, including a bind-mounted ancestor alias. */
    int check=open_absolute(q.root,0,q.custody_dev,q.custody_ino);close(check);
    int lock=openat(custody_fd,"lock",O_RDWR|O_CREAT|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC,0600);
    struct stat ls;if(lock<0 || !checked_stat(lock,&ls,0) || (ls.st_mode&0777)!=0600 ||
        flock(lock,LOCK_EX|LOCK_NB))finish("HELD");
    size_t count=0;uint64_t bytes=0;budget(custody_fd,0,&count,&bytes);
    if(bytes+q.body_len+q.before_len+q.after_len+8192>MAX_CUSTODY)finish("HELD");
    char scope[80];snprintf(scope,sizeof scope,"%" PRIx64 "-%" PRIx64,q.root_dev,q.root_ino);
    if(q.command==FENCE && mkdirat(custody_fd,scope,0700) && errno!=EEXIST)finish("HELD");
    scope_fd=openat(custody_fd,scope,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    struct stat ss;if(scope_fd<0 || !checked_stat(scope_fd,&ss,1))finish("STALE");
    unsigned char current[16]={0};
    if(exists_at(scope_fd,"fence")){int fd=open_metadata(scope_fd,"fence");size_t n;unsigned char *p=read_file(fd,&n,16);
        if(n!=16)finish("HELD");
        memcpy(current,p,16);free(p);close(fd);}
    if(q.command==FENCE){
        char token[33],record[48];hex(token,q.token,16);snprintf(record,sizeof record,"token-%s",token);
        if(!memcmp(current,q.token,16)){
            int fd=open_metadata(scope_fd,record);int equal=bytes_equal(fd,q.body,q.body_len);close(fd);
            if(!equal)finish("STALE");
        }else{
            if(memcmp(current,q.previous,16))finish("STALE");
            if(exists_at(scope_fd,record)){int fd=open_metadata(scope_fd,record);int equal=bytes_equal(fd,q.body,q.body_len);close(fd);if(!equal)finish("STALE");}
            publish_blob(scope_fd,record,q.body,q.body_len);
            /* fence.pending is completed only for the exact requested token. */
            if(exists_at(scope_fd,"fence")){
                int fd=openat(scope_fd,"fence.pending",O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
                if(fd<0){fd=openat(scope_fd,"fence.pending",O_RDWR|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);if(fd<0 || !bytes_equal(fd,q.token,16))finish("HELD");}
                else write_all(fd,q.token,16,0);
                sync_fd(fd);close(fd);
                if(renameat(scope_fd,"fence.pending",scope_fd,"fence"))fail_io();
                sync_fd(scope_fd);
            }else publish_blob(scope_fd,"fence",q.token,16);
        }
        sync_fd(scope_fd);sync_fd(custody_fd);finish("FENCED");
    }
    if(q.command!=OBSERVE && (memcmp(current,q.token,16) || exists_at(scope_fd,"fence.pending")))finish("STALE");
    char effect_name[33];hex(effect_name,q.effect,16);
    int fresh=0;
    if(q.command==APPLY || q.command==CONTINUE){if(!mkdirat(scope_fd,effect_name,0700))fresh=1;else if(errno!=EEXIST)finish("HELD");}
    effect_fd=openat(scope_fd,effect_name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    struct stat es;if(effect_fd<0 || !checked_stat(effect_fd,&es,1))finish("UNKNOWN");
    if(!zero(q.previous,16)){
        /* Adoption never overwrites the original request or recovery files.
         * Only explicit CONTINUE may resume an old generation's intent. */
        if(fresh || q.command!=CONTINUE)finish("STALE");
        int old=open_metadata(effect_fd,"request");size_t length;
        unsigned char *body=read_file(old,&length,CLEANUP_MAX_INPUT);close(old);
        size_t offset=8+strlen(q.root)+strlen(q.custody)+32;
        if(length!=q.body_len || offset+32>length ||
            memcmp(body,q.body,offset) || memcmp(body+offset,q.previous,16) ||
            memcmp(body+offset+32,q.body+offset+32,length-offset-32))finish("STALE");
        /* Retain immutable per-generation admission, including its predecessor. */
        char token[33],record[48];hex(token,q.token,16);
        snprintf(record,sizeof record,"adopt-%s",token);
        publish_blob(effect_fd,record,q.body,q.body_len);
        free(body);
    }else if(fresh || q.command==CONTINUE)publish_blob(effect_fd,"request",q.body,q.body_len);
    int request=open_metadata(effect_fd,"request");int equal=bytes_equal(request,q.body,q.body_len);close(request);
    if(!equal && zero(q.previous,16))finish("STALE");
    sync_fd(scope_fd);sync_fd(custody_fd);checkpoint("retained");
    effect(fresh);
    return 70;
}
